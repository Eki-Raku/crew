//go:build !go1.24

package domain

import "errors"

func mvpDocumentList(string) ([]string, error) {
	return []string{}, nil
}

func mvpAssignmentSources(_ string, selected []string) ([]mvpSource, error) {
	if len(selected) != 0 {
		return nil, errors.New("scoped Markdown snapshots require Go 1.24")
	}
	return []mvpSource{}, nil
}
