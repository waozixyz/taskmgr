[Back to the app](../README.md)

Commands below run from the repository root unless stated otherwise.

# Task Manager

Task Manager runs on its own or as a Ziran guest. It lists desktop windows and their child
processes, sorts and filters processes, and graphs CPU, kernel, memory, swap and
GPU activity. You can switch to or close an application window, run a shell
command, and send SIGTERM to a selected process or group after confirmation.

Run `ziran install` from this directory with the current Ziran launcher, then
`make check all linux`. The guest image is `build/taskmgr.zx` and the standalone
app is `build/taskmgr`, a 400 × 480 window. The provider lives in `provider/taskmgr/`
and is declared as the app's own `taskmgr` service. A host that embeds the guest
must register that provider and broker it exclusively to this guest. The
provider needs Linux procfs, GLib and Xlib. Application window controls use the X11 EWMH
interface. GPU graphs appear for DRM drivers that report the relevant counters
through sysfs. With NVIDIA's driver, whose cards have no such counters, the
provider starts a display-free helper from the host executable. The helper
loads NVML, samples once a second and streams each card's usage and video
memory, plus each process's GPU share. The Applications tab then shows a GPU
column for each window and its child processes. The helper exits with the host,
or after ten seconds without a snapshot request, and starts again on the next
one. Without NVIDIA's driver no helper starts. Other drivers that publish DRM
fdinfo counters, such as AMD and Intel, give each window's processes a GPU share
from those counters. Ending a process requires Linux pidfds and normal signal
permissions.

Use Ctrl+1, Ctrl+2 and Ctrl+3, or Ctrl+Tab and Ctrl+Shift+Tab, to change tabs,
Ctrl+R to open Run New Task, and F5 to refresh. Set
`TASKMGR_TAB=applications`, `processes` or `performance` to choose the first
tab. The View menu changes the refresh rate, pauses sampling and shows kernel
times. Processes are grouped by image name, with every codex process under
`codex`; Options turns grouping and the end-process confirmation on or off.
Applications totals CPU and memory over each window's process tree, and
Performance shows commit and kernel-memory totals.

## Android

`make android` builds `build/taskmgr.apk`. Werkzeug embeds `src/android.tsx`
as its Task Manager guest. The host connects the `taskmgr` Android service and
frame callbacks to `src/TaskManager.tsx`. Both the Ziran guest and React Native
reference use this screen, the typed client in `src/mobile.ts` and the Java
provider. The screen imports React, React Native and `@mui/material`. The SDK's
`tests/benchmarks/react-native/werkzeug` directory contains the comparison build.

Processes opens first. Filter by name, package, PID or state, select a column
heading to sort, and tap a row for details. Memory is proportional set size
(PSS). Android can withhold other processes' PSS. The dash marks an unavailable
measurement. Performance shows device RAM, storage and uptime alongside the
hosting app's CPU share across all cores and its PSS. The gauges update every
two seconds and the ActivityManager report runs on a worker at most once per
six seconds unless Refresh is pressed. Pause stops automatic updates.
The client acknowledges the last process snapshot so Android can send only
counters between reports. Pending report polls leave the table untouched.

A normal Android app has limited visibility. On a development phone the full
ActivityManager report requires both DUMP and Usage Access. Run these commands
for the installed development package, using `xyz.waozi.werkzeug.debug` for the
embedded version or `xyz.waozi.taskmgr` for the standalone app.

```sh
package=xyz.waozi.taskmgr
adb shell pm grant "$package" android.permission.DUMP
adb shell pm grant "$package" android.permission.PACKAGE_USAGE_STATS
adb shell appops set "$package" GET_USAGE_STATS allow
```

Apps lists launchable packages separately. A worker resolves and sorts launcher
labels while the process table loads. Open launches an app and App info
opens its Android settings. On Android versions before 14, End task requests a
background stop after confirmation. Android can restart services. Android 14
and later require the user to manage other apps from their system settings.
