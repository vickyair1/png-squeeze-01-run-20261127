[![make.fun competition](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/vickyair1/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/vickyair1/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

# PNG Squeeze — smallest lossless PNG for 1280×720 screenshots

A lossless PNG re-encoder for [make.fun's **Squeeze screenshots into the smallest PNG** bounty](https://make.fun/bounty/png-squeeze-01-run-20261127). One program, `main.ts` (Node 22, no dependencies), reads each 1280×720 RGBA screenshot and writes it back as the smallest valid PNG it can — every pixel exact, including fully transparent pixels' colours.

## How it works

- **Full PNG decoder** — IHDR/PLTE/tRNS/IDAT/IEND only, bit depth 8, CRC-checked.
- **Lossless screen, kit-style** — every form tried: palette by count and by luminance (≤256 colours), otherwise grey / RGB / grey+alpha / RGBA with tRNS key where applicable; filters 0/1/2/4/minsum/pairs, brute force only when bpp ≤ 2. Winner picked by zlib level-6 size including PLTE/tRNS overhead.
- **Custom optimal-parsing deflate** — hash-chain match search + two DP passes with Huffman-length refinement, dynamic/fixed/stored block choice; deep search (maxChain 64) for small filtered data, fast search (maxChain 32) for large, 256 KiB blocks.
- **Self-verify** — re-decodes its own output and byte-compares RGBA; on any failure it falls back to copying the input (still a valid, answered instance).

## Verification (kit scorer, practice set)

- **Score 736,664** (mean 736.66 points/instance) vs house baseline fixed-paeth 420,399 — +75%. Live rank 1 on the same practice set: 705,550.
- `passed: 1`, 8/8 answered, every instance exact.
- Deterministic: three full runs write byte-identical outputs for all 8 instances.
- Runtime ~37 s for the whole set (60 s wall), peak RSS ~378 MB (512 MB limit). Entry 44,402 bytes (1 MiB repo limit).
- `makefun check`: see SUBMISSION.md.
