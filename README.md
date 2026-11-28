# Typst Editor for OpenCloud

Typst Editor is an [OpenCloud](https://opencloud.eu/) Web extension for creating and editing [Typst](https://typst.app/) documents. It compiles documents to PDF in the browser and reads project files from OpenCloud.

## Features

- Edit `.typ` files with syntax highlighting, VS Code-style shortcuts and compiler diagnostics.
- Preview PDFs as you type, with zoom, selectable text and clickable links. Open a live preview in a separate tab.
- Browse project folders and create, upload, rename or delete files according to your OpenCloud permissions.
- Save all open files and collaborate in real time when OpenCloud's Yjs service is configured.
- Download the PDF or save it alongside the entry file.

The first file opened in the editor is the entry file. Its folder is the project root. Opening another file from the project panel keeps the same entry file. The preview includes unsaved changes and updates 200 ms after typing stops.

## Requirements

- OpenCloud Web 8.3, tested with OpenCloud 9.2.0.
- A browser with WebAssembly support.
- OpenCloud's [Yjs service](https://docs.opencloud.eu/docs/admin/configuration/collaborative-editing/) for real-time collaboration.

## Installation

Build the extension with Bun:

```sh
bun install --frozen-lockfile
bun run build
```

Copy the contents of `dist/` into a `typst/` directory under OpenCloud's apps directory. With Docker, for example, mount `./dist:/apps/typst:ro` and set `WEB_ASSET_APPS_PATH=/apps`.

Configure the CSP as described below, then restart OpenCloud. Create a file with **New → Typst document** or open an existing `.typ` file with **Typst Editor**.

See the [OpenCloud extension documentation](https://docs.opencloud.eu/docs/dev/web/extension-system/) for application installation.

## CSP requirements

Add the following directives to the proxy's CSP configuration:

```yaml
directives:
    script-src:
        - "'wasm-unsafe-eval'"
    connect-src:
        - "https://packages.typst.org"
        - "https://raw.githubusercontent.com"
```

WebAssembly runs the compiler. Typst Universe provides `@preview` packages, and GitHub hosts the font files loaded on demand. See the [proxy CSP documentation](https://github.com/opencloud-eu/opencloud/blob/main/services/proxy/README.md#content-security-policy).

## Fonts and privacy

Place project fonts in a `fonts/` folder at the project root. In supported browsers, **Use system fonts** requests access to fonts installed on the device.

When a document uses a missing font, the editor looks for it in Google Fonts and refreshes the preview after loading it. PDF export waits for font loading to finish. A notification identifies fonts that could not be loaded.

Compilation and PDF rendering run on the client. Project files are read from OpenCloud; package and font requests go to the public services listed above. Those services can see the requested package or font names and the client's IP address.

## Development

```sh
bun install --frozen-lockfile
bun run format       # Format the project
bun run lint         # Run Oxlint
bun run check        # Check Vue and TypeScript
bun test             # Run unit tests
bun run build        # Build into dist/
bun run test:e2e     # Run browser tests with Docker
```

The end-to-end suite starts temporary OpenCloud and Yjs containers and requires Chromium. Set `CHROMIUM` to its executable path if it is already installed.
