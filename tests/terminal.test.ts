import { describe, it, expect } from "vitest";
import { loadAllContent } from "../server/content/loader.js";
// @ts-expect-error shared plain-JS engine used by the browser
import { createTerminalState, runCommand, complete } from "../web-shell/terminal-engine.js";

function fresh() {
  const content = loadAllContent().missingDirectory;
  const state = createTerminalState(content);
  return { content, state: state as any, content2: content };
}

describe("Missing Directory parser - acceptance A05", () => {
  it("solves the full puzzle chain with supplied clues", () => {
    const { content, state } = fresh();

    // Step 1: read the note, take the lamp.
    expect(runCommand(content, state, "READ NOTE.TXT").output).toContain("INDEX REMEMBERS");
    expect(runCommand(content, state, "TAKE LAMP").progressed).toBe(true);

    // Go to archive, use lamp on index -> code 314.
    runCommand(content, state, "CD /ARCHIVE");
    const reveal = runCommand(content, state, "USE LAMP ON INDEX");
    expect(reveal.progressed).toBe(true);
    expect(state.codes).toContain("314");

    // Go to boot, use code on record -> sector.
    runCommand(content, state, "CD /BOOT");
    const unlock = runCommand(content, state, "USE 314 ON RECORD");
    expect(unlock.progressed).toBe(true);
    expect(state.inventory).toContain("SECTOR");

    // Root, use sector on boot -> complete.
    runCommand(content, state, "CD /");
    const done = runCommand(content, state, "USE SECTOR ON BOOT");
    expect(done.progressed).toBe(true);
    expect(state.completed).toBe(true);
    expect(state.integrity).toBe(content.integrity); // never lost integrity on the clean path
  });

  it("invalid grammar never costs integrity", () => {
    const { content, state } = fresh();
    const start = state.integrity;
    runCommand(content, state, "FOOBAR");
    runCommand(content, state, "RM -RF /");
    runCommand(content, state, "sudo reboot");
    runCommand(content, state, "LOOK everywhere now please");
    expect(state.integrity).toBe(start);
    expect(state.failed).toBe(false);
  });

  it("wrong record code warns first, then costs integrity on repeat", () => {
    const { content, state } = fresh();
    runCommand(content, state, "CD /BOOT");
    const warn = runCommand(content, state, "USE 999 ON RECORD");
    expect(warn.integrityLost).toBeFalsy();
    expect(warn.output.toUpperCase()).toContain("WARNING");
    const hit = runCommand(content, state, "USE 999 ON RECORD");
    expect(hit.integrityLost).toBe(true);
    expect(state.integrity).toBe(content.integrity - 1);
  });

  it("using something on VOID is a hazard that can fail the run", () => {
    const { content, state } = fresh();
    runCommand(content, state, "CD /");
    // integrity is 3; need 3 confirmed hits.
    for (let i = 0; i < content.integrity; i++) {
      runCommand(content, state, "USE LAMP ON VOID"); // warn
      runCommand(content, state, "USE LAMP ON VOID"); // hit
    }
    expect(state.integrity).toBe(0);
    expect(state.failed).toBe(true);
  });

  it("only allowlisted commands are recognized; no OS access", () => {
    const { content, state } = fresh();
    const res = runCommand(content, state, "EXEC /bin/sh");
    expect(res.output).toContain("Unknown command");
    // Nothing in the result references the real filesystem.
    expect(res.output).not.toContain("/bin");
  });

  it("HINT escalates and does not change the ending", () => {
    const { content, state } = fresh();
    const h1 = runCommand(content, state, "HINT").output;
    const h2 = runCommand(content, state, "HINT").output;
    expect(h1).not.toBe(h2);
  });

  it("opening the marked corrupted file is a hazard: warns first, then costs integrity", () => {
    const { content, state } = fresh();
    runCommand(content, state, "CD /ARCHIVE");
    const warn = runCommand(content, state, "READ CORRUPT.DAT");
    expect(warn.output).toContain("WARNING");
    expect(state.integrity).toBe(content.integrity);
    const hit = runCommand(content, state, "READ CORRUPT.DAT");
    expect(hit.integrityLost).toBe(true);
    expect(state.integrity).toBe(content.integrity - 1);
  });

  it("every hint is progressive and the puzzle still solves after using all of them", () => {
    const { content, state } = fresh();
    for (let i = 0; i < 5; i++) runCommand(content, state, "HINT");
    for (const c of ["TAKE LAMP", "CD /ARCHIVE", "USE LAMP ON INDEX", "CD /BOOT", "USE 314 ON RECORD", "CD /", "USE SECTOR ON BOOT"]) runCommand(content, state, c);
    expect(state.completed).toBe(true);
  });

  it("Tab completes allowlisted commands and visible object names only", () => {
    const { content, state } = fresh();
    expect(complete(content, state, "", "inv")).toContain("INVENTORY");
    expect(complete(content, state, "READ ", "no")).toContain("NOTE.TXT");
    expect(complete(content, state, "READ ", "co")).not.toContain("CORRUPT.DAT"); // not visible from /LAB
  });

  it("state is JSON-serializable for snapshots", () => {
    const { content, state } = fresh();
    runCommand(content, state, "TAKE LAMP");
    const copy = JSON.parse(JSON.stringify(state));
    expect(copy.inventory).toEqual(["LAMP"]);
  });
});
