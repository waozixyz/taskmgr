ZIRAN ?= ../../ziran/ziran/ziran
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
	$(ZIRAN) check src/android.tsx
	$(ZIRAN) check src/android-standalone.tsx

.PHONY: android
android:
	ZIRAN_ANDROID_APK=$(BUILD_DIR)/taskmgr.apk \
	ZIRAN_ANDROID_VERSION_CODE=2 ZIRAN_ANDROID_VERSION_NAME=0.2 \
	ZIRAN_ANDROID_PACKAGE=xyz.waozi.taskmgr \
	ZIRAN_ANDROID_MANIFEST=$(CURDIR)/packaging/android/AndroidManifest.xml \
	../../ziran/ziran/android/build.sh build $(CURDIR)/src/android-standalone.tsx
