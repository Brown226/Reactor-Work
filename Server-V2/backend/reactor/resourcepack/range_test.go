package reactorresourcepack

import "testing"

func TestParseSingleRange(t *testing.T) {
	for _, tc := range []struct {
		name      string
		header    string
		size      int64
		start     int64
		end       int64
		partial   bool
		wantError bool
	}{
		{"无 Range", "", 10, 0, 9, false, false},
		{"闭区间", "bytes=2-5", 10, 2, 5, true, false},
		{"开放尾", "bytes=5-", 10, 5, 9, true, false},
		{"后缀", "bytes=-3", 10, 7, 9, true, false},
		{"后缀超过文件", "bytes=-100", 10, 0, 9, true, false},
		{"尾部裁剪", "bytes=0-99", 10, 0, 9, true, false},
		{"起点越界", "bytes=10-11", 10, 0, 0, false, true},
		{"多段", "bytes=0-1,3-4", 10, 0, 0, false, true},
		{"零后缀", "bytes=-0", 10, 0, 0, false, true},
		{"空文件 Range", "bytes=0-0", 0, 0, 0, false, true},
		{"非法单位", "items=0-1", 10, 0, 0, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseSingleRange(tc.header, tc.size)
			if tc.wantError {
				if err == nil {
					t.Fatalf("应拒绝 Range %q", tc.header)
				}
				return
			}
			if err != nil || got.start != tc.start || got.end != tc.end || got.partial != tc.partial {
				t.Fatalf("Range 解析错误: %+v %v", got, err)
			}
		})
	}
}
