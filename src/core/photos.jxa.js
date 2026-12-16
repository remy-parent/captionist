// JXA — run via: osascript -l JavaScript photos.jxa.js <list | export <id> <dir> | set <id> <text>>
// The value returned by run() is read from stdout by photos.ts.
function run(argv) {
  const [cmd, id, arg] = argv;
  const Photos = Application("Photos");

  if (cmd === "list") {
    // `selection` = photos currently selected in the Photos app (read-only)
    return JSON.stringify(
      Photos.selection().map((item) => {
        const date = item.date();
        const loc = item.location();
        const hasLoc = Array.isArray(loc) && loc[0] != null && loc[1] != null;
        return {
          id: item.id(),
          filename: item.filename(),
          description: item.description() || null,
          date: date ? date.toISOString() : null,
          location: hasLoc ? { lat: loc[0], lon: loc[1] } : null,
        };
      })
    );
  }

  const item = Photos.mediaItems.byId(id);

  if (cmd === "export") {
    // arg = destination folder (already created). usingOriginals: false → rendered JPEG
    Photos.export([item], { to: Path(arg), usingOriginals: false });
    return "ok";
  }

  if (cmd === "set") {
    // In JXA, a property is read by calling it as a function, but written by assignment
    item.description = arg;
    return "ok";
  }

  throw new Error("unknown command: " + cmd);
}
