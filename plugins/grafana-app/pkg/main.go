package main

import (
	"os"

	"github.com/grafana/grafana-plugin-sdk-go/backend/datasource"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/openegiz-io/openegiz/plugins/grafana-app/pkg/identityproxy"
)

func main() {
	if err := datasource.Manage("openegiz-identity-datasource", identityproxy.New, datasource.ManageOpts{}); err != nil {
		log.DefaultLogger.Error("Identity Proxy stopped", "error", err)
		os.Exit(1)
	}
}
