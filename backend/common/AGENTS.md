# SlopTotal Local GPU Backend — Agent Instructions

This directory is the SlopTotal Local GPU backend runtime.
If you are an AI agent operating on behalf of the user, **do not open a browser**: use the CLI or HTTP APIs directly.

- Read `skills/sloptotal-backend/SKILL.md` for the full API & workflow guide.
- Quick health check: `python3 st_cli.py status`
- Check/apply incremental updates from `localsrv`: `python3 update.py --check` / `python3 update.py --yes`
- Analyze a file: `python3 st_cli.py analyze <file>`
- Polish/de-AI a file: `python3 st_cli.py polish <input_file> -o <output_file>`
