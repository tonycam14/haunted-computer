# Product: The Haunted Computer Lab

A local, offline-first retro arcade. A fictional beige computer, the HOLLOW II, loads fictional floppy disks. Each disk is a compact original game. Losing triggers a short authored scare, never a plain GAME OVER card. Repeated failures raise a shared haunt level that changes the presentation.

## The disks
- Number Crunch After Dark: 6x5 grid math game (multiples, primes, expression equality). 3 hearts, enemies, 4 costumes with abilities.
- The Missing Directory: typed command adventure over local JSON. Never a real shell.
- Crypt Runner: single-screen ladder platformer, 5 candles, 2 skeleton pursuers, 3 hearts, 3 maps.
- Something Below (bonus disk 4): a fish chooses Eat, Chase away, Ignore, Shallow escape or Deep escape against a timer; survive 10 encounters for a bonus fragment. Disks 1-3 alone unlock RELEASE.
  - Decided: disk 4 ends at 10 survived encounters instead of running endlessly like the original. Every HOLLOW II run must end in either a win (a fragment) or one failure (one scare, one haunt step); an endless run can only end in death, so every disk 4 session would end in a scare and a haunt rise however well it went.
  - Decided: disk 4 stays a bonus, not a requirement for RELEASE. It is a timed reflex disk with no step mode, so requiring it would lock screen-reader and step-mode players out of the ending.

## Non-negotiable product rules
- The player uses the keyboard only. No clicking required anywhere in the game UI.
- Everything works offline with zero AI and zero internet. Bedrock is optional flavor only.
- Haunt level changes presentation only. It never changes math correctness, collision rules, or puzzle solutions.
- Exactly one scare per failed run. Escape, skip, and restart all lead to the same aftermath without a duplicate penalty.
- No strobe, no extreme volume spikes, no fake OS errors, no touching the player's real files.
- Reduced-motion and scare-intensity (Off/Mild/Full) settings must always be honored.
- All characters, sprites, text, and sounds are original. Do not copy historical game code or art.
  - Recorded exception (owner decision): disk 4 deliberately follows MECC's Odell Lake (1986) in its screen layout, its five actions, and its published species x creature scoring table. Its art, code, animation, and text are original. Do not extend this exception to other disks or to copying any original assets. Keep the credit to MECC's Odell Lake and the non-affiliation note in README.md and the packaged README.txt (owner decision).

## Tone
Quiet, patient, slightly wrong. The Caretaker is lonely, not cruel. Lines are short (max 90 chars).
