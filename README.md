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
through sysfs. Ending a process requires Linux pidfds and normal signal
permissions.

Use Ctrl+Tab and Ctrl+Shift+Tab to change tabs, Ctrl+R to open Run New Task, and
F5 to refresh. The View menu changes the refresh rate and pauses sampling.
