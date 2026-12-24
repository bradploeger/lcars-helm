# LCARS Helm

A desktop for Windows, in the style of LCARS, that becomes yours as you use it. It takes the place of the
Start button and the taskbar, and can start in place of `explorer.exe`.

- Your apps open inside a frame. What you use most gets the most room in the side column. Nothing swaps places.
- The top offers what you usually open next, once you have done it twice.
- **Not what I meant** takes a press back. It closes what just opened and asks what you wanted. The button learns.
- Every screen gets its own frame. Extra screens start with only a thin edge; press it to open the frame there.
  Move an app to another screen, and Helm opens it there from then on.
- **Files** looks after your files. The folders you use most get the most room. See below.
- The **Windows key** opens Find. Only keys that lead somewhere are lit.
- **What Helm knows** shows everything it has learned, and forgets any of it. It is one file:
  `%APPDATA%\Helm\memory.json`. Helm blocks its own access to the internet.

**Status: early.** Every change runs on real Windows, with one and two screens and with scaling, in
[GitHub Actions](.github/workflows/windows.yml). Taking the place of explorer.exe at sign-in has not been tried yet.

![LCARS Helm on two screens](docs/screens.png)

## Try it

Unzip, and run `Helm.exe`. Windows may warn that it doesn't know the maker, because the program isn't signed.
Setup > Leave Helm brings the taskbar back. So does ending Helm any other way. If Helm is ever stuck, run `Back to Windows.cmd`.

`%APPDATA%\Helm\log.txt` notes what Helm did to the screen since it last started, for when something looks wrong.
It stays on your PC, like everything else.

## Files

Press a name to open it. Press the color before a name to mark it, and Copy, Move, Rename and Delete appear at the
bottom. Copy and Move hold on to what you marked: go to the right folder and press **Put here**.

- **Not what I meant** takes the last thing back, also a move or a delete. Deleted files go to the Recycle Bin. On a disk
  without one, such as most USB sticks and network drives, Helm leaves the file alone.
- Nothing is ever overwritten. A second `a.txt` becomes `a (2).txt`.
- Type to see only the names with that in them. Backspace goes up a folder. Ctrl+C, X, V, A and Z work inside Files.
- **Keep on the frame** gives a folder a segment of its own.

![Files](docs/files.png)

## In place of explorer.exe

Setup > Replace explorer.exe. This is for your account only, and takes effect at the next sign-in. **It is new:
try it when you can afford a minute of trouble.** What is known to be missing without explorer.exe:

- icons next to the clock, and notifications
- some Store apps, and the Win+A and Win+N panels

Ways back: Setup > Give explorer.exe its place back. Or hold **Shift** while signing in. Or press
Ctrl+Shift+Esc, choose Run new task, and run `Back to Windows.cmd`. If Helm doesn't start or stops twice,
explorer.exe gets its place back by itself.

## Your own style

Helm is drawn with HTML and CSS. Rules in `%APPDATA%\Helm\style.css` are applied over `app/ui/*.css`.

## Code

- `app/engine/` what Helm learns, plain JavaScript with no screen: `node --test`
- `app/ui/` the two pages: the frame, and the viewer for Helm's own pages
- `app/main.js` windows and wiring, on Electron; `app/desktop.js` talks to the PC
- `app/files.js` what Files does; `app/recycle.js` gets things back out of the Recycle Bin
- `native/` the only part that is tied to Windows, in Rust
- `e2e/run.mjs` uses all of Helm on a pretend PC. `npx electron . --pretend` lets you do it by hand, on any system
- `e2e/windows.ps1` uses Helm on real Windows and fails if anything on the screen keeps changing
- `package.sh` builds the Windows version

## Manifesto

Helm is built by the principles at [bradploeger.com/manifesto](https://bradploeger.com/manifesto/).

## Legal

STAR TREK ® and related marks are trademarks of CBS Studios Inc. All rights reserved.
Helm is in no way affiliated with CBS Studios Inc. LCARS was designed by graphic artist Michael Okuda.
The font is Antonio, under the SIL Open Font License.
