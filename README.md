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
as its Task Manager guest. The TSX uses `react` and `react-native` imports.
Its native module requests the `taskmgr` Android service. The guest also
uses the `react` display service for logical viewport sizes.

Apps lists launchable packages. Open starts an app and App info opens the
Android system page where the user can manage that package. Processes shows
only the processes Android reports to this app. Performance reports device
memory, storage, uptime and CPU count, and the hosting process's memory and
CPU use. One fully occupied core is 100%. These measurements refresh every
two seconds while the tab is visible unless paused.
