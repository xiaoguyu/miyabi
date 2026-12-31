package drive

import (
	"context"
	"log/slog"
	"path"
	"strings"

	"github.com/ppxb/miyabi/internal/domain"
	"github.com/ppxb/miyabi/internal/ent"
	"github.com/ppxb/miyabi/internal/ent/file"
	"github.com/ppxb/miyabi/internal/pan"
)

const subtitleFolderThreshold = 10

type pan115Writer interface {
	MakeDirectory(ctx context.Context, accessToken, parentID, name string) (pan.Directory, error)
	Move(ctx context.Context, accessToken string, fileIDs []string, targetDirID string) error
	Upload(ctx context.Context, accessToken, parentID, fileName string, body []byte) (string, error)
}

// Pan115SubtitleUpload reports where a subtitle was uploaded on 115.
type Pan115SubtitleUpload struct {
	FileName      string
	DirectoryID   string
	CreatedFolder bool
	MovedVideo    bool
}

// Upload115Subtitle uploads a subtitle to the movie's 115 directory. When the
// video's current directory contains more than 10 entries, it creates (or
// reuses) a folder named after the video stem, moves the video into it, and
// uploads the subtitle beside the video.
func (d *Drive) Upload115Subtitle(ctx context.Context, movieID int, fileName func(videoName string) string, body []byte) (Pan115SubtitleUpload, error) {
	if len(body) == 0 {
		return Pan115SubtitleUpload{}, domain.E(domain.KindInvalid, "字幕内容不能为空", nil)
	}
	record, source, err := d.find115MovieFile(ctx, movieID)
	if err != nil {
		return Pan115SubtitleUpload{}, err
	}
	sess, err := d.OpenSource(ctx, source)
	if err != nil {
		return Pan115SubtitleUpload{}, err
	}
	accountSess, ok := sess.(*accountSession)
	if !ok {
		return Pan115SubtitleUpload{}, domain.E(domain.KindInvalid, "当前存储源不支持上传字幕", nil)
	}
	writer, ok := accountSess.client.(pan115Writer)
	if !ok {
		return Pan115SubtitleUpload{}, domain.E(domain.KindInvalid, "当前存储源不支持上传字幕", nil)
	}

	if record.IsFolder {
		resolved, err := ResolveFolder(ctx, sess, source, movieID, record)
		if err != nil {
			return Pan115SubtitleUpload{}, err
		}
		if len(resolved) == 0 {
			return Pan115SubtitleUpload{}, errEmptyMovieFolder
		}
		record = resolved[0]
	}

	info, err := SourceInfo(ctx, sess, record.FileID)
	if err != nil {
		return Pan115SubtitleUpload{}, err
	}
	if info.IsDirectory || !domain.IsVideo(info.Name) {
		return Pan115SubtitleUpload{}, domain.E(domain.KindNotFound, "视频已不在当前媒体目录中，请重新扫描", nil)
	}

	parentID := info.ParentID
	videoName := info.Name
	subName := path.Base(strings.TrimSpace(fileName(videoName)))
	if subName == "" || subName == "." || subName == "/" {
		return Pan115SubtitleUpload{}, domain.E(domain.KindInvalid, "无法生成有效的字幕文件名", nil)
	}
	page, err := sess.List(ctx, parentID, 0)
	if err != nil {
		return Pan115SubtitleUpload{}, err
	}
	count := page.Total
	if count == 0 && len(page.Files) > 0 {
		count = len(page.Files)
	}

	targetDirID := parentID
	createdFolder := false
	movedVideo := false
	if count > subtitleFolderThreshold {
		folderName := videoFolderName(videoName)
		existingID, err := findChildDirectory(ctx, sess, parentID, folderName, page)
		if err != nil {
			return Pan115SubtitleUpload{}, err
		}
		if existingID != "" {
			targetDirID = existingID
		} else {
			if err := accountSess.checkSource(); err != nil {
				return Pan115SubtitleUpload{}, err
			}
			created, err := accountWithToken(ctx, accountSess, func(token string) (pan.Directory, error) {
				return writer.MakeDirectory(ctx, token, parentID, folderName)
			})
			if err != nil {
				return Pan115SubtitleUpload{}, err
			}
			targetDirID = created.ID
			createdFolder = true
		}

		if err := accountSess.checkSource(); err != nil {
			return Pan115SubtitleUpload{}, err
		}
		if _, err := accountWithToken(ctx, accountSess, func(token string) (struct{}, error) {
			return struct{}{}, writer.Move(ctx, token, []string{record.FileID}, targetDirID)
		}); err != nil {
			return Pan115SubtitleUpload{}, err
		}
		movedVideo = true

		if err := updateMovedVideoIndex(ctx, sess, record, targetDirID, folderName, videoName); err != nil {
			slog.WarnContext(ctx, "update moved 115 video index failed",
				"movie_id", movieID, "file_id", record.FileID, "target_dir_id", targetDirID, "error", err)
		}
	}

	if err := accountSess.checkSource(); err != nil {
		return Pan115SubtitleUpload{}, err
	}
	if _, err := accountWithToken(ctx, accountSess, func(token string) (string, error) {
		return writer.Upload(ctx, token, targetDirID, subName, body)
	}); err != nil {
		return Pan115SubtitleUpload{}, err
	}

	return Pan115SubtitleUpload{
		FileName:      subName,
		DirectoryID:   targetDirID,
		CreatedFolder: createdFolder,
		MovedVideo:    movedVideo,
	}, nil
}

func (d *Drive) find115MovieFile(ctx context.Context, movieID int) (*ent.File, domain.LibrarySource, error) {
	records, err := d.database.File.Query().
		Where(file.MovieIDEQ(movieID), file.AccountIDNEQ("")).
		Order(ent.Asc(file.FieldIsFolder), ent.Desc(file.FieldSize), ent.Asc(file.FieldID)).
		All(ctx)
	if err != nil {
		return nil, domain.LibrarySource{}, err
	}
	for _, record := range records {
		source, ok, err := d.MountFor(ctx, record.AccountID, record.RootID)
		if err != nil {
			return nil, domain.LibrarySource{}, err
		}
		if ok && source.Provider == Provider115 {
			return record, source, nil
		}
	}
	return nil, domain.LibrarySource{}, domain.E(domain.KindInvalid, "当前影片不在 115 网盘中", nil)
}

func videoFolderName(videoName string) string {
	stem := strings.TrimSpace(strings.TrimSuffix(videoName, path.Ext(videoName)))
	if stem == "" {
		return strings.TrimSpace(videoName)
	}
	return stem
}

func findChildDirectory(ctx context.Context, sess Session, parentID, name string, firstPage pan.FilePage) (string, error) {
	for _, entry := range firstPage.Files {
		if entry.IsDirectory && entry.Name == name {
			return entry.ID, nil
		}
	}
	offset := len(firstPage.Files)
	if firstPage.NextOffset > offset {
		offset = firstPage.NextOffset
	}
	if (firstPage.HasMore != nil && !*firstPage.HasMore) || (firstPage.HasMore == nil && firstPage.Total <= offset) {
		return "", nil
	}
	for {
		page, err := sess.List(ctx, parentID, offset)
		if err != nil {
			return "", err
		}
		for _, entry := range page.Files {
			if entry.IsDirectory && entry.Name == name {
				return entry.ID, nil
			}
		}
		if len(page.Files) == 0 || (page.HasMore != nil && !*page.HasMore) {
			return "", nil
		}
		nextOffset := offset + len(page.Files)
		if page.NextOffset > offset {
			nextOffset = page.NextOffset
		}
		if page.Total > 0 && nextOffset >= page.Total {
			return "", nil
		}
		offset = nextOffset
	}
}

func updateMovedVideoIndex(ctx context.Context, sess Session, record *ent.File, targetDirID, folderName, videoName string) error {
	newPath := record.Path
	if newPath != "" {
		dir := path.Dir(newPath)
		if dir == "." {
			newPath = path.Join(folderName, videoName)
		} else {
			newPath = path.Join(dir, folderName, videoName)
		}
	}
	return sess.Commit(ctx, func(tx *ent.Tx) error {
		update := tx.File.UpdateOneID(record.ID).SetParentID(targetDirID)
		if newPath != "" {
			update = update.SetPath(newPath)
		}
		return update.Exec(ctx)
	})
}
