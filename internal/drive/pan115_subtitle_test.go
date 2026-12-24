package drive

import (
	"context"
	"errors"
	"path"
	"slices"
	"strings"
	"testing"

	"github.com/ppxb/miyabi/internal/domain"
	"github.com/ppxb/miyabi/internal/ent"
	"github.com/ppxb/miyabi/internal/pan"
)

func setupMountedDrive(t *testing.T, client Client) (*Drive, *ent.Client) {
	t.Helper()
	d := newTestDrive(t, client)
	var stub *stubClient
	switch c := client.(type) {
	case *stubClient:
		stub = c
	case *writableStubClient:
		stub = c.stubClient
	default:
		t.Fatalf("unexpected client type %T", client)
	}
	mountTestSource(t, d, stub, testSource)
	return d, d.database
}

type writableStubClient struct {
	*stubClient
	mkdir  func(context.Context, string, string, string) (pan.Directory, error)
	move   func(context.Context, string, []string, string) error
	upload func(context.Context, string, string, string, []byte) (string, error)
}

func (c *writableStubClient) MakeDirectory(ctx context.Context, token, parentID, name string) (pan.Directory, error) {
	return c.mkdir(ctx, token, parentID, name)
}

func (c *writableStubClient) Move(ctx context.Context, token string, fileIDs []string, targetDirID string) error {
	return c.move(ctx, token, fileIDs, targetDirID)
}

func (c *writableStubClient) Upload(ctx context.Context, token, parentID, fileName string, body []byte) (string, error) {
	return c.upload(ctx, token, parentID, fileName, body)
}

func TestUpload115SubtitleKeepsCurrentDirWhenAtMostTenFiles(t *testing.T) {
	ctx := t.Context()
	var mkdirCalled, moveCalled bool
	var uploadedParent, uploadedName string

	client := &writableStubClient{
		stubClient: &stubClient{
			info: func(_ context.Context, _ string, fileID string) (pan.FileInfo, error) {
				return pan.FileInfo{
					File: pan.File{ID: fileID, ParentID: "10", Name: "ABC-123.mp4", PickCode: "pc1"},
					Path: []pan.Directory{{ID: "0", Name: "root"}, {ID: "10", Name: "Movies"}},
				}, nil
			},
			list: func(_ context.Context, _ string, dirID string, _ int, _ int) (pan.FilePage, error) {
				return pan.FilePage{
					Total:   10,
					HasMore: new(false),
					Path:    []pan.Directory{{ID: "0", Name: "root"}, {ID: dirID, Name: "Movies"}},
				}, nil
			},
		},
		mkdir: func(_ context.Context, _, _, _ string) (pan.Directory, error) {
			mkdirCalled = true
			return pan.Directory{}, nil
		},
		move: func(_ context.Context, _ string, _ []string, _ string) error {
			moveCalled = true
			return nil
		},
		upload: func(_ context.Context, _, parentID, name string, _ []byte) (string, error) {
			uploadedParent, uploadedName = parentID, name
			return "sub1", nil
		},
	}

	d, db := setupMountedDrive(t, client)
	movie := db.Movie.Create().SetCode("ABC-123").SetTitle("Test").SaveX(ctx)
	db.File.Create().
		SetFileID("vid1").
		SetParentID("10").
		SetName("ABC-123.mp4").
		SetSize(1 << 30).
		SetPickCode("pc1").
		SetAccountID(testSource.AccountID).
		SetRootID(testSource.Directory.ID).
		SetPath("/Movies/ABC-123.mp4").
		SetMovieID(movie.ID).
		SaveX(ctx)

	res, err := d.Upload115Subtitle(ctx, movie.ID, func(videoName string) string {
		return strings.TrimSuffix(videoName, path.Ext(videoName)) + ".zh-CN.srt"
	}, []byte("subtitle"))
	if err != nil {
		t.Fatalf("Upload115Subtitle error = %v", err)
	}
	if mkdirCalled || moveCalled {
		t.Fatalf("expected no mkdir/move when count=10, got mkdir=%v move=%v", mkdirCalled, moveCalled)
	}
	if uploadedParent != "10" || uploadedName != "ABC-123.zh-CN.srt" {
		t.Fatalf("uploaded = (%q, %q), want (10, ABC-123.zh-CN.srt)", uploadedParent, uploadedName)
	}
	if res.CreatedFolder || res.MovedVideo || res.DirectoryID != "10" {
		t.Fatalf("result = %+v", res)
	}
}

func TestUpload115SubtitleCreatesFolderAndMovesVideoWhenMoreThanTenFiles(t *testing.T) {
	ctx := t.Context()
	var mkdirParent, mkdirName string
	var movedIDs []string
	var moveTarget, uploadedParent, uploadedName string

	client := &writableStubClient{
		stubClient: &stubClient{
			info: func(_ context.Context, _ string, fileID string) (pan.FileInfo, error) {
				return pan.FileInfo{
					File: pan.File{ID: fileID, ParentID: "10", Name: "ABC-123.mp4", PickCode: "pc1"},
					Path: []pan.Directory{{ID: "0", Name: "root"}, {ID: "10", Name: "Movies"}},
				}, nil
			},
			list: func(_ context.Context, _ string, dirID string, _ int, _ int) (pan.FilePage, error) {
				return pan.FilePage{
					Total:   11,
					HasMore: new(false),
					Files:   []pan.File{{ID: "vid1", ParentID: "10", Name: "ABC-123.mp4"}},
					Path:    []pan.Directory{{ID: "0", Name: "root"}, {ID: dirID, Name: "Movies"}},
				}, nil
			},
		},
		mkdir: func(_ context.Context, _, parentID, name string) (pan.Directory, error) {
			mkdirParent, mkdirName = parentID, name
			return pan.Directory{ID: "99", Name: name}, nil
		},
		move: func(_ context.Context, _ string, fileIDs []string, targetDirID string) error {
			movedIDs = append([]string(nil), fileIDs...)
			moveTarget = targetDirID
			return nil
		},
		upload: func(_ context.Context, _, parentID, name string, _ []byte) (string, error) {
			uploadedParent, uploadedName = parentID, name
			return "sub1", nil
		},
	}

	d, db := setupMountedDrive(t, client)
	movie := db.Movie.Create().SetCode("ABC-123").SetTitle("Test").SaveX(ctx)
	fileRow := db.File.Create().
		SetFileID("vid1").
		SetParentID("10").
		SetName("ABC-123.mp4").
		SetSize(1 << 30).
		SetPickCode("pc1").
		SetAccountID(testSource.AccountID).
		SetRootID(testSource.Directory.ID).
		SetPath("/Movies/ABC-123.mp4").
		SetMovieID(movie.ID).
		SaveX(ctx)

	res, err := d.Upload115Subtitle(ctx, movie.ID, func(videoName string) string {
		return strings.TrimSuffix(videoName, path.Ext(videoName)) + ".zh-CN.srt"
	}, []byte("subtitle"))
	if err != nil {
		t.Fatalf("Upload115Subtitle error = %v", err)
	}
	if mkdirParent != "10" || mkdirName != "ABC-123" {
		t.Fatalf("mkdir = (%q, %q), want (10, ABC-123)", mkdirParent, mkdirName)
	}
	if !slices.Equal(movedIDs, []string{"vid1"}) || moveTarget != "99" {
		t.Fatalf("move = (%v, %q), want ([vid1], 99)", movedIDs, moveTarget)
	}
	if uploadedParent != "99" || uploadedName != "ABC-123.zh-CN.srt" {
		t.Fatalf("upload = (%q, %q), want (99, ABC-123.zh-CN.srt)", uploadedParent, uploadedName)
	}
	if !res.CreatedFolder || !res.MovedVideo || res.DirectoryID != "99" {
		t.Fatalf("result = %+v", res)
	}

	updated := db.File.GetX(ctx, fileRow.ID)
	if updated.ParentID != "99" || updated.Path != "/Movies/ABC-123/ABC-123.mp4" {
		t.Fatalf("updated file = (parent=%q, path=%q)", updated.ParentID, updated.Path)
	}
}

func TestUpload115SubtitleReusesExistingSameNameFolder(t *testing.T) {
	ctx := t.Context()
	var mkdirCalled bool
	var moveTarget, uploadedParent string

	client := &writableStubClient{
		stubClient: &stubClient{
			info: func(_ context.Context, _ string, fileID string) (pan.FileInfo, error) {
				return pan.FileInfo{
					File: pan.File{ID: fileID, ParentID: "10", Name: "ABC-123.mp4", PickCode: "pc1"},
					Path: []pan.Directory{{ID: "0", Name: "root"}, {ID: "10", Name: "Movies"}},
				}, nil
			},
			list: func(_ context.Context, _ string, dirID string, _ int, _ int) (pan.FilePage, error) {
				return pan.FilePage{
					Total:   15,
					HasMore: new(false),
					Files:   []pan.File{{ID: "88", ParentID: "10", Name: "ABC-123", IsDirectory: true}},
					Path:    []pan.Directory{{ID: "0", Name: "root"}, {ID: dirID, Name: "Movies"}},
				}, nil
			},
		},
		mkdir: func(_ context.Context, _, _, _ string) (pan.Directory, error) {
			mkdirCalled = true
			return pan.Directory{}, nil
		},
		move: func(_ context.Context, _ string, _ []string, targetDirID string) error {
			moveTarget = targetDirID
			return nil
		},
		upload: func(_ context.Context, _, parentID, _ string, _ []byte) (string, error) {
			uploadedParent = parentID
			return "sub1", nil
		},
	}

	d, db := setupMountedDrive(t, client)
	movie := db.Movie.Create().SetCode("ABC-123").SetTitle("Test").SaveX(ctx)
	db.File.Create().
		SetFileID("vid1").
		SetParentID("10").
		SetName("ABC-123.mp4").
		SetSize(1 << 30).
		SetPickCode("pc1").
		SetAccountID(testSource.AccountID).
		SetRootID(testSource.Directory.ID).
		SetPath("/Movies/ABC-123.mp4").
		SetMovieID(movie.ID).
		SaveX(ctx)

	res, err := d.Upload115Subtitle(ctx, movie.ID, func(string) string { return "ABC-123.zh-CN.srt" }, []byte("subtitle"))
	if err != nil {
		t.Fatalf("Upload115Subtitle error = %v", err)
	}
	if mkdirCalled || res.CreatedFolder {
		t.Fatalf("expected existing folder reuse without mkdir")
	}
	if moveTarget != "88" || uploadedParent != "88" || !res.MovedVideo {
		t.Fatalf("moveTarget=%q uploadedParent=%q res=%+v", moveTarget, uploadedParent, res)
	}
}

func TestUpload115SubtitleRejectsNon115Movie(t *testing.T) {
	ctx := t.Context()
	d, db := setupMountedDrive(t, &stubClient{})
	movie := db.Movie.Create().SetCode("LOC-001").SetTitle("Local").SaveX(ctx)
	db.File.Create().
		SetFileID("local:1").
		SetName("LOC-001.mp4").
		SetSize(1 << 30).
		SetPath("/local/LOC-001.mp4").
		SetMovieID(movie.ID).
		SaveX(ctx)

	_, err := d.Upload115Subtitle(ctx, movie.ID, func(string) string { return "LOC-001.zh-CN.srt" }, []byte("subtitle"))
	var domainErr *domain.Error
	if !errors.As(err, &domainErr) || domainErr.Kind != domain.KindInvalid {
		t.Fatalf("err = %v, want KindInvalid", err)
	}
}
