// --- A real pseudo-terminal for a CLI that signs in only in one (#2113 D5) ---
//
// `/usr/bin/script` cannot run from the daemon: its stdin is a Node pipe (a
// socket) and script asks it for terminal settings, so it stops with
// "tcgetattr/ioctl: Operation not supported on socket" (PR #2749 review B1).
// python3's pty module opens the terminal itself, so it works with any stdin.
//
// The helper runs the CLI on the terminal at 80x24, copies its stdin to the
// terminal and the terminal to its stdout, and ends with the CLI's code.
// Stopped (TERM, INT, HUP) or left by its parent (stdin closed, stdout gone),
// it sends TERM to the CLI's whole process group, KILL 2 s later, and exits:
// stopping the helper always ends the CLI. Kept 3.9-compatible (the Mac's own
// /usr/bin/python3).

import { findBinary } from "@/voice/transcribe"

export const PTY_HELPER = `
import os, pty, select, signal, struct, sys, time, fcntl, termios
pid, fd = pty.fork()
if pid == 0:
    try:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
        os.execvp(sys.argv[1], sys.argv[1:])
    finally:
        os._exit(127)
deadline = [None]
def group(sig):
    try:
        os.killpg(pid, sig)
    except OSError:
        pass
def stop(*_):
    if deadline[0] is None:
        deadline[0] = time.monotonic() + 2
        group(signal.SIGTERM)
for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    signal.signal(s, stop)
ins = [0, fd]
status = None
while True:
    if deadline[0] is not None and time.monotonic() > deadline[0]:
        group(signal.SIGKILL)
        deadline[0] = float("inf")
    try:
        r = select.select(ins, [], [], 0.25)[0]
    except OSError:
        r = []
    if fd in r:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            break
        try:
            os.write(1, data)
        except OSError:
            stop()
    if 0 in r:
        try:
            data = os.read(0, 65536)
        except OSError:
            data = b""
        if data:
            os.write(fd, data)
        else:
            ins.remove(0)
            stop()
    if not r:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = st
            break
if status is None:
    group(signal.SIGTERM)
    status = os.waitpid(pid, 0)[1]
code = os.waitstatus_to_exitcode(status)
sys.exit(128 - code if code < 0 else code)
`

/** The command that runs `bin args` on a pseudo-terminal, or null when python3 is missing. */
export function ptyCommand(bin: string, args: string[] = [], find: (name: string) => string | null = findBinary): [string, string[]] | null {
  const py = find("python3")
  return py ? [py, ["-c", PTY_HELPER, bin, ...args]] : null
}
