package pan

import (
	"encoding/base64"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestMakeDirectoryAndMove(t *testing.T) {
	client := New()
	defer client.Close()

	var seenMkdir, seenMove bool
	client.http.SetTransport(offlineRoundTrip(func(req *http.Request) (*http.Response, error) {
		body, _ := io.ReadAll(req.Body)
		values, _ := url.ParseQuery(string(body))
		switch req.URL.Path {
		case "/open/folder/add":
			seenMkdir = true
			if values.Get("pid") != "100" || values.Get("file_name") != "ABC-123" {
				t.Errorf("mkdir form = %v", values)
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": {"application/json"}},
				Body:       io.NopCloser(strings.NewReader(`{"state":true,"code":0,"data":{"file_id":200,"file_name":"ABC-123"}}`)),
				Request:    req,
			}, nil
		case "/open/ufile/move":
			seenMove = true
			if values.Get("file_ids") != "f1,f2" || values.Get("to_cid") != "200" {
				t.Errorf("move form = %v", values)
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": {"application/json"}},
				Body:       io.NopCloser(strings.NewReader(`{"state":true,"code":0,"data":{}}`)),
				Request:    req,
			}, nil
		default:
			t.Fatalf("unexpected path %s", req.URL.Path)
			return nil, nil
		}
	}))

	dir, err := client.MakeDirectory(t.Context(), "token", "100", "ABC-123")
	if err != nil {
		t.Fatalf("MakeDirectory error = %v", err)
	}
	if dir.ID != "200" || dir.Name != "ABC-123" {
		t.Fatalf("dir = %+v, want {200 ABC-123}", dir)
	}
	if err := client.Move(t.Context(), "token", []string{"f1", "f2"}, "200"); err != nil {
		t.Fatalf("Move error = %v", err)
	}
	if !seenMkdir || !seenMove {
		t.Fatalf("expected both mkdir and move requests")
	}
}

func TestUploadRapidAndOSSFlowWithSignCheck(t *testing.T) {
	payload := []byte("1\n00:00:01,000 --> 00:00:02,000\nhello subtitle\n")

	t.Run("rapid upload", func(t *testing.T) {
		client := New()
		defer client.Close()
		client.http.SetTransport(offlineRoundTrip(func(req *http.Request) (*http.Response, error) {
			body, _ := io.ReadAll(req.Body)
			values, _ := url.ParseQuery(string(body))
			if req.URL.Path != "/open/upload/init" {
				t.Fatalf("unexpected path %s", req.URL.Path)
			}
			if values.Get("target") != "U_1_99" || values.Get("file_name") != "ABC-123.zh-CN.srt" || values.Get("fileid") != SHA1(payload) {
				t.Errorf("unexpected init form = %v", values)
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": {"application/json"}},
				Body:       io.NopCloser(strings.NewReader(`{"state":true,"code":0,"data":{"status":2,"file_id":"9001","callback":[]}}`)),
				Request:    req,
			}, nil
		}))

		id, err := client.Upload(t.Context(), "token", "99", "ABC-123.zh-CN.srt", payload)
		if err != nil {
			t.Fatalf("Upload error = %v", err)
		}
		if id != "9001" {
			t.Fatalf("fileID = %q, want 9001", id)
		}
	})

	t.Run("sign_check then OSS PUT with callback", func(t *testing.T) {
		client := New()
		defer client.Close()

		initCalls := 0
		var ossCaptured *http.Request
		var ossBody []byte
		client.http.SetTransport(offlineRoundTrip(func(req *http.Request) (*http.Response, error) {
			switch req.URL.Path {
			case "/open/upload/init":
				initCalls++
				body, _ := io.ReadAll(req.Body)
				values, _ := url.ParseQuery(string(body))
				if initCalls == 1 {
					return &http.Response{
						StatusCode: http.StatusOK,
						Header:     http.Header{"Content-Type": {"application/json"}},
						Body:       io.NopCloser(strings.NewReader(`{"state":true,"code":0,"data":{"status":7,"pick_code":"pc1","sign_key":"sk1","sign_check":"2-10","callback":[]}}`)),
						Request:    req,
					}, nil
				}
				wantSign := SHA1(payload[2:11])
				if values.Get("sign_key") != "sk1" || values.Get("sign_val") != wantSign || values.Get("pick_code") != "pc1" {
					t.Errorf("second init form = %v, want sign_val=%s", values, wantSign)
				}
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": {"application/json"}},
					Body: io.NopCloser(strings.NewReader(
						`{"state":true,"code":0,"data":{"status":1,"bucket":"fhnfile","object":"sub/path/obj.srt","callback":{"callback":"{\"callbackUrl\":\"https://cb.115.com\"}","callback_var":"{\"x:pick_code\":\"pc1\"}"}}}`,
					)),
					Request: req,
				}, nil
			case "/open/upload/get_token":
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": {"application/json"}},
					Body: io.NopCloser(strings.NewReader(
						`{"state":true,"code":0,"data":[{"endpoint":"http://oss-cn-shenzhen.aliyuncs.com","AccessKeyId":"ak","AccessKeySecret":"secret","SecurityToken":"sts-token","expiration":"2026-12-24T12:00:00Z"}]}`,
					)),
					Request: req,
				}, nil
			default:
				t.Fatalf("unexpected api path %s", req.URL.Path)
				return nil, nil
			}
		}))
		client.media = &http.Client{
			Transport: offlineRoundTrip(func(req *http.Request) (*http.Response, error) {
				ossCaptured = req.Clone(req.Context())
				ossBody, _ = io.ReadAll(req.Body)
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": {"application/json"}},
					Body:       io.NopCloser(strings.NewReader(`{"state":true,"code":0,"data":{"file_id":"9002"}}`)),
					Request:    req,
				}, nil
			}),
		}

		id, err := client.Upload(t.Context(), "token", "99", "ABC-123.zh-CN.srt", payload)
		if err != nil {
			t.Fatalf("Upload error = %v", err)
		}
		if id != "9002" {
			t.Fatalf("fileID = %q, want 9002", id)
		}
		if initCalls != 2 || ossCaptured == nil {
			t.Fatalf("initCalls=%d ossCaptured=%v", initCalls, ossCaptured)
		}
		if ossCaptured.URL.String() != "http://fhnfile.oss-cn-shenzhen.aliyuncs.com/sub/path/obj.srt" {
			t.Errorf("OSS URL = %s", ossCaptured.URL.String())
		}
		if string(ossBody) != string(payload) {
			t.Errorf("OSS body mismatch")
		}
		if ossCaptured.Header.Get("x-oss-security-token") != "sts-token" {
			t.Errorf("missing security token header")
		}
		wantCB := base64.StdEncoding.EncodeToString([]byte(`{"callbackUrl":"https://cb.115.com"}`))
		if ossCaptured.Header.Get("x-oss-callback") != wantCB {
			t.Errorf("x-oss-callback = %q, want %q", ossCaptured.Header.Get("x-oss-callback"), wantCB)
		}
		if !strings.HasPrefix(ossCaptured.Header.Get("Authorization"), "OSS ak:") {
			t.Errorf("Authorization = %q", ossCaptured.Header.Get("Authorization"))
		}
	})
}

func TestBuildOSSObjectURLAvoidsDoubleEscaping(t *testing.T) {
	targetURL, canonicalResource, err := buildOSSObjectURL("http://oss-cn-shenzhen.aliyuncs.com", "fhnfile", "dir/sub title+中文.srt")
	if err != nil {
		t.Fatalf("buildOSSObjectURL error = %v", err)
	}
	if want := "http://fhnfile.oss-cn-shenzhen.aliyuncs.com/dir/sub%20title+%E4%B8%AD%E6%96%87.srt"; targetURL != want {
		t.Errorf("targetURL = %q, want %q", targetURL, want)
	}
	if want := "/fhnfile/dir/sub title+中文.srt"; canonicalResource != want {
		t.Errorf("canonicalResource = %q, want %q", canonicalResource, want)
	}
}

func TestUploadRejectsOSSCallbackFailures(t *testing.T) {
	payload := []byte("subtitle-data")
	cases := []struct {
		name       string
		statusCode int
		body       string
	}{
		{name: "http 203 callback failed xml", statusCode: http.StatusNonAuthoritativeInfo, body: `<Error><Code>CallbackFailed</Code></Error>`},
		{name: "json state false with array data", statusCode: http.StatusOK, body: `{"state":false,"code":990001,"message":"callback rejected","data":[]}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			client := New()
			defer client.Close()
			client.http.SetTransport(offlineRoundTrip(func(req *http.Request) (*http.Response, error) {
				switch req.URL.Path {
				case "/open/upload/init":
					return &http.Response{
						StatusCode: http.StatusOK,
						Header:     http.Header{"Content-Type": {"application/json"}},
						Body: io.NopCloser(strings.NewReader(
							`{"state":true,"code":0,"data":{"status":1,"bucket":"fhnfile","object":"obj.srt","callback":{"callback":"{\"callbackUrl\":\"https://cb.115.com\"}","callback_var":"{\"x:pick_code\":\"pc1\"}"}}}`,
						)),
						Request: req,
					}, nil
				case "/open/upload/get_token":
					return &http.Response{
						StatusCode: http.StatusOK,
						Header:     http.Header{"Content-Type": {"application/json"}},
						Body: io.NopCloser(strings.NewReader(
							`{"state":true,"code":0,"data":{"endpoint":"http://oss-cn-shenzhen.aliyuncs.com","AccessKeyId":"ak","AccessKeySecret":"secret","SecurityToken":"sts-token"}}`,
						)),
						Request: req,
					}, nil
				default:
					t.Fatalf("unexpected path %s", req.URL.Path)
					return nil, nil
				}
			}))
			client.media = &http.Client{
				Transport: offlineRoundTrip(func(req *http.Request) (*http.Response, error) {
					return &http.Response{
						StatusCode: tc.statusCode,
						Body:       io.NopCloser(strings.NewReader(tc.body)),
						Request:    req,
					}, nil
				}),
			}
			if _, err := client.Upload(t.Context(), "token", "99", "a.srt", payload); err == nil {
				t.Fatalf("expected error for %s", tc.name)
			}
		})
	}
}
