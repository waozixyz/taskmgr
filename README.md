# Task Manager

Task Manager runs as a Ziran guest. It lists desktop windows and their child
processes, sorts and filters processes, and graphs CPU, kernel, memory, swap and
GPU activity. You can switch to or close an application window, run a shell
command, and send SIGTERM to a selected process or group after confirmation.

Run `ziran install` from this directory with the current Ziran launcher, then
`make check all`. The guest image is `build/taskmgr.zx`. The host must register
the `taskmgr` provider and broker it exclusively to this guest. The provider
needs Linux procfs, GLib and Xlib. Application window controls use the X11 EWMH
interface. GPU graphs appear for DRM drivers that report the relevant counters
through sysfs. With NVIDIA's driver, whose cards have no such counters, the
provider starts a display-free helper from the host executable. The helper
loads NVML, samples once a second and streams each card's usage and video
memory, plus each process's GPU share. The Applications tab then shows a GPU
column for each window and its child processes. The helper exits with the host,
or after ten seconds without a snapshot request, and starts again on the next
one. Without NVIDIA's driver no helper starts. Ending a process requires Linux pidfds and normal signal
permissions.

Use Ctrl+Tab and Ctrl+Shift+Tab to change tabs, Ctrl+R to open Run New Task, and
F5 to refresh. The View menu changes the refresh rate and pauses sampling.
