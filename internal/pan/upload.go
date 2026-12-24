package pan

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const uploadPreHashBytes = 128 * 1024

// flexString accepts both JSON strings and JSON numbers as a string value.
type flexString string

func (s *flexString) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		*s = ""
		return nil
	}
	if trimmed[0] == '"' {
		var str string
		if err := json.Unmarshal(trimmed, &str); err != nil {
			return err
		}
		*s = flexString(str)
		return nil
	}
	var num json.Number
	if err := json.Unmarshal(trimmed, &num); err != nil {
		return err
	}
	*s = flexString(num.String())
	return nil
}

type uploadCallback struct {
	Callback    string `json:"callback"`
	CallbackVar string `json:"callback_var"`
}

// uploadCallbackField handles 115 returning either an object or an empty array
// for the upload callback payload.
type uploadCallbackField struct {
	uploadCallback
}

func (c *uploadCallbackField) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) || trimmed[0] == '[' {
		c.uploadCallback = uploadCallback{}
		return nil
	}
	return json.Unmarshal(trimmed, &c.uploadCallback)
}

type uploadInitData struct {
	PickCode  string              `json:"pick_code"`
	Status    int                 `json:"status"`
	SignKey   string              `json:"sign_key"`
	SignCheck string              `json:"sign_check"`
	FileID    flexString          `json:"file_id"`
	Target    string              `json:"target"`
	Bucket    string              `json:"bucket"`
	Object    string              `json:"object"`
	Callback  uploadCallbackField `json:"callback"`
}

type uploadToken struct {
	Endpoint        string `json:"endpoint"`
	AccessKeyID     string `json:"AccessKeyId"`
	AccessKeySecret string `json:"AccessKeySecret"`
	SecurityToken   string `json:"SecurityToken"`
	Expiration      string `json:"expiration"`
}

// MakeDirectory creates a folder under parentID via 115's Open API.
func (client *Client) MakeDirectory(ctx context.Context, accessToken, parentID, name string) (Directory, error) {
	type mkdirWire struct {
		apiResponse
		Data struct {
			FileID   flexString `json:"file_id"`
			FileName string     `json:"file_name"`
		} `json:"data"`
	}
	result, err := apiRequest[mkdirWire](
		client,
		client.http.R().SetContext(ctx).SetAuthToken(accessToken).SetFormData(map[string]string{
			"pid":       parentID,
			"file_name": name,
		}),
		http.MethodPost,
		apiURL+"/open/folder/add",
		"create directory",
	)
	if err != nil {
		return Directory{}, err
	}
	id := string(result.Data.FileID)
	if id == "" {
		return Directory{}, fmt.Errorf("115 create directory response is missing file_id")
	}
	dirName := result.Data.FileName
	if dirName == "" {
		dirName = name
	}
	return Directory{ID: id, Name: dirName}, nil
}

// Move moves one or more files/folders into targetDirID via 115's Open API.
func (client *Client) Move(ctx context.Context, accessToken string, fileIDs []string, targetDirID string) error {
	if len(fileIDs) == 0 {
		return nil
	}
	_, err := apiRequest[apiResponse](
		client,
		client.http.R().SetContext(ctx).SetAuthToken(accessToken).SetFormData(map[string]string{
			"file_ids": strings.Join(fileIDs, ","),
			"to_cid":   targetDirID,
		}),
		http.MethodPost,
		apiURL+"/open/ufile/move",
		"move files",
	)
	return err
}

// Upload uploads a small file (such as a subtitle) to parentID on 115. It
// supports rapid upload, secondary range-hash verification, and single-PUT
// Aliyun OSS upload with 115's server callback.
func (client *Client) Upload(ctx context.Context, accessToken, parentID, fileName string, body []byte) (string, error) {
	if len(body) == 0 {
		return "", fmt.Errorf("115 upload body is empty")
	}
	fullSHA1 := SHA1(body)
	preSHA1 := SHA1(body[:min(len(body), uploadPreHashBytes)])

	initData, err := client.uploadInit(ctx, accessToken, parentID, fileName, int64(len(body)), fullSHA1, preSHA1, "", "", "")
	if err != nil {
		return "", err
	}
	if initData.Status != 2 && initData.SignKey != "" && initData.SignCheck != "" {
		signVal, err := computeSignCheck(body, initData.SignCheck)
		if err != nil {
			return "", err
		}
		initData, err = client.uploadInit(ctx, accessToken, parentID, fileName, int64(len(body)), fullSHA1, preSHA1, initData.PickCode, initData.SignKey, signVal)
		if err != nil {
			return "", err
		}
	}
	if initData.Status == 2 {
		return string(initData.FileID), nil
	}
	if initData.Status != 1 {
		return "", fmt.Errorf("115 upload init returned unexpected status %d", initData.Status)
	}
	if initData.Bucket == "" || initData.Object == "" {
		return "", fmt.Errorf("115 upload init response is missing bucket or object")
	}

	token, err := client.uploadGetToken(ctx, accessToken)
	if err != nil {
		return "", err
	}
	fileID, err := client.putOSSObject(ctx, token, initData, body)
	if err != nil {
		return "", err
	}
	if fileID == "" {
		fileID = string(initData.FileID)
	}
	return fileID, nil
}

func (client *Client) uploadInit(ctx context.Context, accessToken, parentID, fileName string, fileSize int64, fileSHA1, preSHA1, pickCode, signKey, signVal string) (uploadInitData, error) {
	type uploadInitWire struct {
		apiResponse
		Data uploadInitData `json:"data"`
	}
	form := map[string]string{
		"file_name": fileName,
		"file_size": strconv.FormatInt(fileSize, 10),
		"target":    "U_1_" + parentID,
		"fileid":    fileSHA1,
		"preid":     preSHA1,
		"topupload": "0",
	}
	if pickCode != "" {
		form["pick_code"] = pickCode
	}
	if signKey != "" {
		form["sign_key"] = signKey
	}
	if signVal != "" {
		form["sign_val"] = signVal
	}
	result, err := apiRequest[uploadInitWire](
		client,
		client.http.R().SetContext(ctx).SetAuthToken(accessToken).SetFormData(form),
		http.MethodPost,
		apiURL+"/open/upload/init",
		"upload init",
	)
	if err != nil {
		return uploadInitData{}, err
	}
	return result.Data, nil
}

func (client *Client) uploadGetToken(ctx context.Context, accessToken string) (uploadToken, error) {
	type uploadTokenWire struct {
		apiResponse
		Data json.RawMessage `json:"data"`
	}
	result, err := apiRequest[uploadTokenWire](
		client,
		client.http.R().SetContext(ctx).SetAuthToken(accessToken),
		http.MethodGet,
		apiURL+"/open/upload/get_token",
		"upload token",
	)
	if err != nil {
		return uploadToken{}, err
	}
	raw := bytes.TrimSpace(result.Data)
	if len(raw) > 0 && raw[0] == '[' {
		var list []json.RawMessage
		if err := json.Unmarshal(raw, &list); err != nil {
			return uploadToken{}, fmt.Errorf("decode 115 upload token list: %w", err)
		}
		if len(list) == 0 {
			return uploadToken{}, fmt.Errorf("115 upload token response is empty")
		}
		raw = list[0]
	}
	var token uploadToken
	if err := json.Unmarshal(raw, &token); err != nil {
		return uploadToken{}, fmt.Errorf("decode 115 upload token: %w", err)
	}
	if token.Endpoint == "" || token.AccessKeyID == "" || token.AccessKeySecret == "" || token.SecurityToken == "" {
		return uploadToken{}, fmt.Errorf("115 upload token response is missing OSS credentials")
	}
	return token, nil
}

func computeSignCheck(body []byte, spec string) (string, error) {
	parts := strings.Split(spec, "-")
	if len(parts) != 2 {
		return "", fmt.Errorf("invalid 115 sign_check range %q", spec)
	}
	start, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil {
		return "", fmt.Errorf("invalid 115 sign_check start %q: %w", spec, err)
	}
	end, err := strconv.Atoi(strings.TrimSpace(parts[1]))
	if err != nil {
		return "", fmt.Errorf("invalid 115 sign_check end %q: %w", spec, err)
	}
	if start < 0 || end < start || end >= len(body) {
		return "", fmt.Errorf("115 sign_check range %q out of bounds for %d bytes", spec, len(body))
	}
	return SHA1(body[start : end+1]), nil
}

func (client *Client) putOSSObject(ctx context.Context, token uploadToken, initData uploadInitData, body []byte) (string, error) {
	targetURL, canonicalResource, err := buildOSSObjectURL(token.Endpoint, initData.Bucket, initData.Object)
	if err != nil {
		return "", err
	}
	putCtx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(putCtx, http.MethodPut, targetURL, bytes.NewReader(body))
	if err != nil {
		return "", fmt.Errorf("build 115 OSS upload request: %w", err)
	}
	contentType := "application/octet-stream"
	date := time.Now().UTC().Format(http.TimeFormat)
	req.ContentLength = int64(len(body))
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Date", date)
	req.Header.Set("x-oss-security-token", token.SecurityToken)
	hasCallback := false
	if cb := encodeOSSCallback(initData.Callback.Callback); cb != "" {
		req.Header.Set("x-oss-callback", cb)
		hasCallback = true
	}
	if cbVar := encodeOSSCallback(initData.Callback.CallbackVar); cbVar != "" {
		req.Header.Set("x-oss-callback-var", cbVar)
	}
	req.Header.Set("Authorization", signOSSRequest(http.MethodPut, contentType, date, req.Header, canonicalResource, token.AccessKeyID, token.AccessKeySecret))

	resp, err := client.media.Do(req)
	if err != nil {
		return "", fmt.Errorf("115 OSS upload failed: %w", err)
	}
	defer resp.Body.Close()
	respBody, err := ReadBody(resp.Body)
	if err != nil {
		return "", fmt.Errorf("read 115 OSS upload response: %w", err)
	}
	if hasCallback {
		if resp.StatusCode != http.StatusOK {
			return "", fmt.Errorf("115 OSS upload callback returned HTTP %d%s", resp.StatusCode, UpstreamDetail(respBody))
		}
	} else if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("115 OSS upload returned HTTP %d%s", resp.StatusCode, UpstreamDetail(respBody))
	}
	if trimmed := bytes.TrimSpace(respBody); len(trimmed) > 0 {
		if trimmed[0] != '{' {
			if hasCallback {
				return "", fmt.Errorf("115 OSS upload callback returned unexpected body%s", UpstreamDetail(trimmed))
			}
			return "", nil
		}
		var callbackResp struct {
			State   *bool           `json:"state"`
			Code    int             `json:"code"`
			Message string          `json:"message"`
			Data    json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(trimmed, &callbackResp); err != nil {
			return "", fmt.Errorf("decode 115 upload callback response: %w", err)
		}
		if (callbackResp.State != nil && !*callbackResp.State) || callbackResp.Code != 0 {
			return "", apiResponse{State: false, Code: callbackResp.Code, Message: callbackResp.Message}.err()
		}
		if data := bytes.TrimSpace(callbackResp.Data); len(data) > 0 && data[0] == '{' {
			var payload struct {
				FileID flexString `json:"file_id"`
			}
			if err := json.Unmarshal(data, &payload); err == nil {
				return string(payload.FileID), nil
			}
		}
	}
	return "", nil
}

func buildOSSObjectURL(endpoint, bucket, object string) (string, string, error) {
	raw := strings.TrimSpace(endpoint)
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return "", "", fmt.Errorf("invalid 115 OSS endpoint %q", endpoint)
	}
	if !strings.HasPrefix(strings.ToLower(parsed.Host), strings.ToLower(bucket)+".") {
		parsed.Host = bucket + "." + parsed.Host
	}
	cleanObject := strings.TrimPrefix(object, "/")
	segments := strings.Split(cleanObject, "/")
	for i, seg := range segments {
		segments[i] = url.PathEscape(seg)
	}
	parsed.Path = "/" + cleanObject
	parsed.RawPath = "/" + strings.Join(segments, "/")
	return parsed.String(), "/" + bucket + "/" + cleanObject, nil
}

func encodeOSSCallback(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, "{") {
		return base64.StdEncoding.EncodeToString([]byte(trimmed))
	}
	return trimmed
}

func signOSSRequest(method, contentType, date string, headers http.Header, canonicalResource, accessKeyID, accessKeySecret string) string {
	var ossKeys []string
	for key := range headers {
		lower := strings.ToLower(key)
		if strings.HasPrefix(lower, "x-oss-") {
			ossKeys = append(ossKeys, lower)
		}
	}
	sort.Strings(ossKeys)
	var canonicalHeaders strings.Builder
	for _, key := range ossKeys {
		canonicalHeaders.WriteString(key)
		canonicalHeaders.WriteByte(':')
		for i, value := range headers.Values(key) {
			if i > 0 {
				canonicalHeaders.WriteByte(',')
			}
			canonicalHeaders.WriteString(strings.TrimSpace(value))
		}
		canonicalHeaders.WriteByte('\n')
	}
	stringToSign := method + "\n\n" + contentType + "\n" + date + "\n" + canonicalHeaders.String() + canonicalResource
	mac := hmac.New(sha1.New, []byte(accessKeySecret))
	_, _ = mac.Write([]byte(stringToSign))
	signature := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	return "OSS " + accessKeyID + ":" + signature
}
