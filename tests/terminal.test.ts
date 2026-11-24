import { describe, it, expect } from "vitest";
import { loadAllContent } from "../server/content/loader.js";
// @ts-expect-error shared plain-JS engine used by the browser
import { createTerminalState, runCommand, complete } from "../web-shell/terminal-engine.js";

function fresh() {
  const content = loadAllContent().missingDirectory;
  const state = createTerminalState(content);
  return { content, state: state as any };
}

type Content = ReturnType<typeof fresh>["content"];
const run = (content: Content, state: any, cmds: string[]) => cmds.map((c) => runCommand(content, state, c));

/** The clean route, step by step: each group ends with the command that solves a puzzle step. */
const ROUTE = [
  ["READ NOTE.TXT", "TAKE LAMP", "CD /ARCHIVE", "USE LAMP ON INDEX"],
  ["CD /BOOT", "USE 314 ON RECORD"],
  ["CD /", "USE SECTOR ON BOOT"],
];

/** A code that matches no puzzle step, so it is always a wrong code. */
const WRONG_CODE = "999";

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

  it("accepts the code typed the way the clue shows it: USE 3 1 4 ON RECORD", () => {
    const { content, state } = fresh();
    run(content, state, [...ROUTE[0], "CD /BOOT"]);
    const unlock = runCommand(content, state, "USE 3 1 4 ON RECORD");
    expect(unlock.progressed).toBe(true);
    expect(state.inventory).toContain("SECTOR");
    expect(state.integrity).toBe(content.integrity);
  });

  it("the right code before the INDEX step is harmless and does nothing", () => {
    const { content, state } = fresh();
    runCommand(content, state, "CD /BOOT");
    for (const attempt of ["USE 314 ON RECORD", "USE 314 ON RECORD", "USE 3 1 4 ON RECORD"]) {
      const r = runCommand(content, state, attempt);
      expect(r.output).not.toContain("WARNING");
      expect(r.integrityLost).toBeFalsy();
      expect(r.progressed).toBeFalsy();
    }
    expect(state.inventory).not.toContain("SECTOR");
    expect(state.integrity).toBe(content.integrity);
  });

  it("the right code after it already worked is harmless", () => {
    const { content, state } = fresh();
    run(content, state, [...ROUTE[0], ...ROUTE[1]]);
    for (let i = 0; i < 2; i++) {
      const r = runCommand(content, state, "USE 314 ON RECORD");
      expect(r.output).not.toContain("WARNING");
      expect(r.integrityLost).toBeFalsy();
      expect(r.progressed).toBeFalsy();
    }
    expect(state.inventory.filter((i: string) => i === "SECTOR")).toHaveLength(1);
    // And after the disk is whole.
    run(content, state, ROUTE[2]);
    expect(state.completed).toBe(true);
    const after = runCommand(content, state, "USE 314 ON RECORD");
    expect(after.integrityLost).toBeFalsy();
    expect(state.integrity).toBe(content.integrity);
  });

  it("invalid grammar never costs integrity", () => {
    const { content, state } = fresh();
    const start = state.integrity;
    const junk = [
      "FOOBAR", "RM -RF /", "sudo reboot", "LOOK everywhere now please", "", "   ",
      "USE", "USE ON", "USE LAMP", "USE LAMP ON", "USE ON RECORD", "USE 999", "CD", "READ", "TAKE",
      "USE LAMP ON NOTHING", "READ NOTHING", "CD /NOWHERE", "USE 1 2 X ON RECORD", "TAKE INDEX",
    ];
    // Twice in a row, so a repeat of the same nonsense never counts as a confirmed hazard.
    for (const c of junk) {
      for (let i = 0; i < 2; i++) expect(runCommand(content, state, c).integrityLost).toBeFalsy();
    }
    // Also from /BOOT, where the keypad lives.
    runCommand(content, state, "CD /BOOT");
    for (const c of junk) {
      for (let i = 0; i < 2; i++) expect(runCommand(content, state, c).integrityLost).toBeFalsy();
    }
    expect(state.integrity).toBe(start);
    expect(state.failed).toBe(false);
  });

  it("wrong record code warns first, then costs integrity on the immediate repeat", () => {
    const { content, state } = fresh();
    expect(content.puzzle.some((p) => p.code === WRONG_CODE)).toBe(false);
    runCommand(content, state, "CD /BOOT");
    const warn = runCommand(content, state, `USE ${WRONG_CODE} ON RECORD`);
    expect(warn.integrityLost).toBeFalsy();
    expect(warn.output.toUpperCase()).toContain("WARNING");
    expect(state.integrity).toBe(content.integrity);
    const hit = runCommand(content, state, `USE ${WRONG_CODE} ON RECORD`);
    expect(hit.integrityLost).toBe(true);
    expect(state.integrity).toBe(content.integrity - 1);
    // A fired hazard does not stay armed: the next try warns again.
    const again = runCommand(content, state, `USE ${WRONG_CODE} ON RECORD`);
    expect(again.output).toContain("WARNING");
    expect(state.integrity).toBe(content.integrity - 1);
  });

  it("a different wrong code right after a warning warns again instead of charging", () => {
    const { content, state } = fresh();
    runCommand(content, state, "CD /BOOT");
    const other = "888";
    expect(content.puzzle.some((p) => p.code === other)).toBe(false);
    expect(runCommand(content, state, `USE ${WRONG_CODE} ON RECORD`).output).toContain("WARNING");
    const second = runCommand(content, state, `USE ${other} ON RECORD`);
    expect(second.output).toContain("WARNING");
    expect(second.integrityLost).toBeFalsy();
    expect(state.integrity).toBe(content.integrity);
  });

  it("a warning arms only the very next command: warn, other command, repeat warns again", () => {
    const { content, state } = fresh();
    runCommand(content, state, "CD /BOOT");
    const hazards = [
      { setup: "CD /BOOT", cmd: `USE ${WRONG_CODE} ON RECORD` },
      { setup: "CD /ARCHIVE", cmd: "READ CORRUPT.DAT" },
      { setup: "CD /", cmd: "USE LAMP ON VOID" },
    ];
    runCommand(content, state, "CD /LAB");
    runCommand(content, state, "TAKE LAMP");
    for (const { setup, cmd } of hazards) {
      runCommand(content, state, setup);
      for (const between of ["LOOK", "FOOBAR", "HINT", "STATUS"]) {
        expect(runCommand(content, state, cmd).output).toContain("WARNING");
        runCommand(content, state, between);
        expect(runCommand(content, state, cmd).output, `${cmd} after ${between}`).toContain("WARNING");
        runCommand(content, state, between); // disarm again before the next round
      }
    }
    expect(state.integrity).toBe(content.integrity);
  });

  it("using something on VOID is a hazard that can fail the run", () => {
    const { content, state } = fresh();
    runCommand(content, state, "TAKE LAMP");
    runCommand(content, state, "CD /");
    // integrity is 3; need 3 confirmed hits.
    for (let i = 0; i < content.integrity; i++) {
      expect(runCommand(content, state, "USE LAMP ON VOID").output).toContain("WARNING");
      expect(runCommand(content, state, "USE LAMP ON VOID").integrityLost).toBe(true);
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

  it("HINT escalates within a step, clamps at the last hint, and does not change the ending", () => {
    const { content, state } = fresh();
    const hints = content.puzzle[0].hints;
    const seen = [0, 1, 2, 3, 4].map(() => runCommand(content, state, "HINT").output);
    expect(seen.slice(0, hints.length)).toEqual(hints);
    expect(new Set(seen.slice(0, hints.length)).size).toBe(hints.length);
    expect(seen.slice(hints.length)).toEqual(seen.slice(hints.length).map(() => hints[hints.length - 1]));
    expect(state.integrity).toBe(content.integrity);
    expect(state.codes).toEqual([]);
    expect(state.inventory).toEqual([]);
  });

  it("HINT follows progress: the text changes after each solved step", () => {
    const { content, state } = fresh();
    const firstHints: string[] = [];
    ROUTE.forEach((group, i) => {
      const h = runCommand(content, state, "HINT").output;
      expect(h).toBe(content.puzzle[i].hints[0]); // a new step starts at its first hint
      firstHints.push(h);
      expect(runCommand(content, state, "HINT").output).toBe(content.puzzle[i].hints[1]);
      const results = run(content, state, group);
      expect(results[results.length - 1].progressed).toBe(true);
    });
    expect(new Set(firstHints).size).toBe(ROUTE.length);
    expect(state.completed).toBe(true);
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
    for (const group of ROUTE) {
      for (let i = 0; i < 5; i++) runCommand(content, state, "HINT");
      run(content, state, group);
    }
    expect(state.completed).toBe(true);
    expect(state.integrity).toBe(content.integrity);
  });

  it("an old snapshot without hintStep keeps working", () => {
    const { content, state } = fresh();
    runCommand(content, state, "HINT");
    const old = JSON.parse(JSON.stringify(state));
    delete old.hintStep;
    expect(runCommand(content, old, "HINT").output).toBe(content.puzzle[0].hints[1]);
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
    runCommand(content, state, "HINT");
    const copy = JSON.parse(JSON.stringify(state));
    expect(copy.inventory).toEqual(["LAMP"]);
    expect(copy).toEqual(state);
  });
});
