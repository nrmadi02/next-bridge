module example.com/app

go 1.26.0

require (
	example.com/shared v0.0.0
	github.com/nrmadi02/next-bridge/go v0.0.0
)

replace example.com/shared => ../shared

replace github.com/nrmadi02/next-bridge/go => ../sdk
