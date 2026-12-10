ZIRAN ?= ../../../ziran
BUILD_DIR ?= $(CURDIR)/build

.PHONY: all check linux
all:
	mkdir -p $(BUILD_DIR)
	$(ZIRAN) build src/app.tsx --target zx -o $(BUILD_DIR)/taskmgr.zx

linux:
	mkdir -p $(BUILD_DIR)
	$(ZIRAN) build src/standalone.tsx --target native -o $(BUILD_DIR)/taskmgr

check:
	$(ZIRAN) check src/app.tsx
	$(ZIRAN) check src/standalone.tsx
