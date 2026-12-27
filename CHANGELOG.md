# Changelog

## Unreleased

- NVIDIA memory usage excludes driver reservations on systems with NVML v2 memory counters.

- Buttons, fields and labels look like the ones of the desktop, without capitals.

- Keep process names readable and values on one line in narrow windows.

- Show CPU use instead of "NaN.NaN%" on systems with a decimal comma.

- Name the command and the reason when Run New Task cannot start it, and say
  "Command started." only after it has.

- Pin the shared toast and the settled SDK cohort, and lock the modules the
  Android screen imports.

- Show command results and system-access problems as dismissible toasts at the
  top right. The status bar now holds only the process, CPU and memory totals.
