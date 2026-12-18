# Contributing

Thanks for helping with MC Console! Bug reports, ideas and pull requests are welcome.

## Getting started

```sh
npm install
cp .env.example .env              # set ADMIN_PASSWORD
npm run mock -w server            # fake Minecraft server, so you don't need a real one
npm run dev                       # http://localhost:5173
```

The [README](README.md#development) explains how to connect to the mock server.

## Before you open a pull request

```sh
npm run typecheck
npm test
npm run build
```

CI runs the same checks and also builds the Docker image.

## Guidelines

- Keep secrets on the backend. The API must never return the MSMP secret or the RCON password.
- MSMP method and notification names follow the [Minecraft Wiki](https://minecraft.wiki/w/Minecraft_Server_Management_Protocol). Results can arrive either as plain values or wrapped in an object. Use `unwrap()` in `server/src/msmp.ts`.
- If you add an MSMP call, also add it to the mock server (`server/scripts/mock-minecraft.ts`), so others can try it without a real server.
- The UI follows the existing look. Colors are variables in `web/src/styles.css`: give a new color a value for the dark theme (`:root`) and the light theme (`:root[data-theme='light']`). Use real `<button>` and `<label>` elements, and keep text readable (WCAG AA contrast).
- TPS/CPU monitoring is out of scope on purpose.

## Releases

`version.txt` holds the version Settings shows. For a release, change it in a commit on `main`, then tag that commit with the same number (no `v`, e.g. `1.0.1`) and publish a GitHub release for the tag. CI fails the tag if `version.txt` says something else.

## Reporting bugs

Please include:

- your Minecraft version and server type (vanilla, Fabric, Paper, Spigot, …)
- how MC Console runs (Docker or from source)
- what you expected and what happened, with the error message shown in MC Console

Please leave secrets, passwords and IP addresses out of issues.
