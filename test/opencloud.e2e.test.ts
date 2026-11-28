import { afterAll, beforeAll, describe, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { type Browser, type Page, chromium } from "playwright-core";

let base = process.env.TYPST_E2E_URL;
function freePort() {
    const socket = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = socket.port;
    socket.stop(true);
    return port;
}
const password = process.env.TYPST_E2E_PASSWORD ?? "TypstTestOnly123";
const server = `typst-e2e-${process.pid}`;
const yjs = `${server}-yjs`;
let browser: Browser | undefined;
let configDir: string | undefined;

function docker(...args: string[]) {
    return Bun.spawnSync(["docker", ...args], { stdout: "inherit", stderr: "inherit" });
}

async function login(page: Page, url: string, username = "admin") {
    const request = page.waitForRequest(
        (request) => request.url().includes("/graph/") && !!request.headers().authorization,
    );
    await page.goto(url);
    await page.locator("#oc-login-username").fill(username);
    await page.locator("#oc-login-password").fill(password);
    await page.locator("#oc-login-password").press("Enter");
    return (await request).headers().authorization;
}

describe.skipIf(process.env.TYPST_E2E !== "1")("Typst in OpenCloud Web", () => {
    beforeAll(async () => {
        if (!base) {
            const port = process.env.TYPST_E2E_PORT ?? freePort();
            base = `https://localhost:${port}`;
            assert.ok(
                await Bun.file("dist/manifest.json").exists(),
                "Build the extension before running the suite",
            );
            configDir = mkdtempSync(resolve(tmpdir(), "typst-e2e-"));
            writeFileSync(
                resolve(configDir, "proxy.yaml"),
                `additional_policies:
  - name: default
    routes:
      - endpoint: /yjs
        backend: http://127.0.0.1:1234
        unprotected: true
`,
            );
            assert.equal(
                docker(
                    "run",
                    "--rm",
                    "-d",
                    "--name",
                    server,
                    "-p",
                    `127.0.0.1:${port}:${port}`,
                    "--entrypoint",
                    "/bin/sh",
                    "-v",
                    `${resolve("dist")}:/apps/typst:ro`,
                    "-v",
                    `${resolve("csp.yaml")}:/etc/opencloud/typst-csp.yaml:ro`,
                    "-v",
                    `${resolve(configDir, "proxy.yaml")}:/etc/opencloud/proxy.yaml:ro`,
                    "-e",
                    "WEB_ASSET_APPS_PATH=/apps",
                    "-e",
                    `IDM_ADMIN_PASSWORD=${password}`,
                    "-e",
                    "OC_INSECURE=true",
                    "-e",
                    `PROXY_HTTP_ADDR=0.0.0.0:${port}`,
                    "-e",
                    `OC_URL=${base}`,
                    "-e",
                    `WEB_OPTION_YJS_SERVER_URL=wss://localhost:${port}/yjs`,
                    "-e",
                    "PROXY_CSP_CONFIG_FILE_LOCATION=/etc/opencloud/typst-csp.yaml",
                    "docker.io/opencloudeu/opencloud-rolling:9.2.0",
                    "-ec",
                    "opencloud init && exec opencloud server",
                ).exitCode,
                0,
            );
            assert.equal(
                docker(
                    "run",
                    "--rm",
                    "-d",
                    "--name",
                    yjs,
                    "--network",
                    `container:${server}`,
                    "-e",
                    "PORT=1234",
                    "-e",
                    `OPENCLOUD_URL=${base}`,
                    "-e",
                    "NODE_TLS_REJECT_UNAUTHORIZED=0",
                    "docker.io/opencloudeu/yjs:1.1.1",
                ).exitCode,
                0,
            );
        }
        const deadline = Date.now() + 45_000;
        async function waitUntilReady(): Promise<void> {
            const status = await fetch(`${base}/status.php`, {
                tls: { rejectUnauthorized: false },
                signal: AbortSignal.timeout(2000),
            }).catch(() => null);
            if (status?.ok) return;
            if (Date.now() > deadline) throw new Error("OpenCloud did not become ready");
            await Bun.sleep(500);
            return waitUntilReady();
        }
        await waitUntilReady();
        browser = await chromium.launch({
            executablePath: process.env.CHROMIUM,
            args: ["--no-sandbox", "--ignore-certificate-errors"],
        });
    }, 180_000);

    afterAll(async () => {
        await browser?.close();
        if (configDir) {
            docker("stop", yjs, server);
            rmSync(configDir, { recursive: true, force: true });
        }
    }, 30_000);

    test("opens a project, renders PDF, synchronizes edits and saves all drafts", async () => {
        assert.ok(browser && base);
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        const peer = await browser.newPage({ ignoreHTTPSErrors: true });
        for (const [name, tab] of [
            ["first", page],
            ["peer", peer],
        ]) {
            tab.on("pageerror", (error) => console.error(name, error.message));
            tab.on("console", (message) => {
                if (
                    message.type() === "error" &&
                    /yjs|monaco|websocket|federation/i.test(message.text())
                )
                    console.error(name, message.text());
            });
            tab.on("websocket", (ws) => {
                if (ws.url().includes("/yjs"))
                    ws.on("socketerror", (error) => console.error(name, "Yjs socket:", error));
            });
        }
        const authorization = await login(page, base);
        const headers = { authorization };
        const drives = await page.request.get(base + "/graph/v1.0/me/drives", { headers });
        assert.ok(drives.ok(), `List drives returned ${drives.status()}: ${await drives.text()}`);
        const drive = (await drives.json()).value.find(
            (d: { driveType: string }) => d.driveType === "personal",
        );
        const project = "000000-typst-yjs-" + Date.now();
        const root = drive.root.webDavUrl.replace(/\/$/, "") + "/" + project;
        const request = (method: string, path: string, data?: string) =>
            page.request.fetch(root + path, { method, headers, data });
        const original = '= Concurrent Typst\n#include "leaf.typ"';
        assert.ok((await request("MKCOL", "")).ok());
        await Promise.all(
            [
                request("PUT", "/root.typ", original),
                request("PUT", "/leaf.typ", "Imported leaf"),
            ].map(async (result) => assert.ok((await result).ok())),
        );

        const folder =
            base + "/files/spaces/personal/admin/" + project + "?view-mode=resource-table";
        const fileIcon = page.waitForResponse((response) =>
            /\/assets\/icon-.*\.svg$/.test(response.url()),
        );
        await page.goto(folder);
        assert.ok((await fileIcon).ok());
        await page
            .getByRole("row")
            .filter({ hasText: "root.typ" })
            .locator('img[src*="/assets/icon-"]')
            .waitFor();
        await page.locator('[data-test-context-menu-resource-name="root.typ"]').click();
        await page.getByText("Open with...", { exact: true }).click();
        const editorAction = page
            .locator(".oc-files-actions-typst-editor-trigger")
            .filter({ hasText: "Typst Editor" });
        await editorAction.locator('img[src*="/assets/icon-"]').waitFor();
        await editorAction.click();
        const line = (tab: Page, text: string) =>
            tab.locator(".monaco-editor .view-line").filter({ hasText: text });
        const saveAll = (tab: Page) => tab.getByRole("button", { name: "Save All", exact: true });
        const participants = (tab: Page) => tab.getByRole("button", { name: /^Participants \(/ });
        await line(page, "Concurrent Typst").waitFor();
        await participants(page).waitFor({ state: "hidden" });
        await login(peer, page.url());
        await line(peer, "Concurrent Typst").waitFor();

        async function append(tab: Page, anchor: string, text: string) {
            await line(tab, anchor).first().click();
            await tab.keyboard.press("Control+End");
            await tab.keyboard.press("Enter");
            await tab.keyboard.insertText(text);
        }
        await append(page, "Concurrent Typst", "First peer text");
        await line(peer, "First peer text").waitFor();
        await peer.locator(".textLayer").getByText("First peer text", { exact: false }).waitFor();
        await participants(page).waitFor({ state: "hidden" });
        await participants(peer).waitFor({ state: "hidden" });
        assert.equal(await (await request("GET", "/root.typ")).text(), original);
        await append(peer, "First peer text", "Second peer text");
        await line(page, "Second peer text").waitFor();
        await line(page, "First peer text").click();
        await page.keyboard.press("Control+z");
        await line(peer, "First peer text").waitFor({ state: "detached" });
        await line(peer, "Second peer text").waitFor();
        await page.keyboard.press("Control+Shift+z");
        await line(peer, "First peer text").waitFor();
        console.log("Two sessions synchronize edits and preview, and undo preserves peer edits");

        const tree = page.getByRole("complementary", { name: "Project files" });
        await tree.getByRole("button", { name: "Folder actions" }).click();
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "Upload files" }).click();
        await (
            await chooser
        ).setFiles([
            { name: "duplicate.txt", mimeType: "text/plain", buffer: Buffer.from("first") },
            { name: "duplicate.txt", mimeType: "text/plain", buffer: Buffer.from("second") },
        ]);
        await page.getByRole("alert").getByText("Duplicate file names: duplicate.txt").waitFor();
        assert.equal((await request("GET", "/duplicate.txt")).status(), 404);
        await tree
            .getByRole("button", { name: /^leaf\.typ/ })
            .locator('img[src*="/assets/icon-"]')
            .waitFor();
        await tree.getByRole("button", { name: /^leaf\.typ/ }).click();
        const direct = await browser.newPage({ ignoreHTTPSErrors: true });
        const leafLink = new URL(page.url());
        leafLink.pathname = leafLink.pathname.replace(/root\.typ$/, "leaf.typ");
        leafLink.searchParams.delete("fileId");
        await login(direct, leafLink.href);
        await line(direct, "Imported leaf").waitFor();
        await line(page, "Imported leaf").click();
        await page.keyboard.press("Control+a");
        await page.keyboard.insertText("Updated shared import");
        await line(direct, "Updated shared import").waitFor();
        await tree.getByRole("button", { name: /^root\.typ/ }).click();
        await append(direct, "Updated shared import", "Background import update");
        await page
            .locator(".textLayer")
            .getByText("Background import update", { exact: false })
            .waitFor();
        await tree.getByRole("button", { name: /^leaf\.typ/ }).click();
        await line(page, "Background import update").waitFor();
        await page
            .locator(".textLayer")
            .getByText("Updated shared import", { exact: false })
            .waitFor();
        await append(peer, "Second peer text", "\nEdit while leaf is active");
        await page
            .locator(".textLayer")
            .getByText("Edit while leaf is active", { exact: false })
            .waitFor();
        const entrySaved = page.waitForResponse(
            (res) => res.request().method() === "PUT" && res.url().endsWith("/root.typ"),
        );
        const leafSaved = page.waitForResponse(
            (res) => res.request().method() === "PUT" && res.url().endsWith("/leaf.typ"),
        );
        await saveAll(page).click();
        assert.ok((await entrySaved).ok());
        assert.ok((await leafSaved).ok());
        assert.match(
            await (await request("GET", "/root.typ")).text(),
            /First peer text[\s\S]*Second peer text[\s\S]*Edit while leaf is active/,
        );
        assert.equal(
            await (await request("GET", "/leaf.typ")).text(),
            "Updated shared import\nBackground import update",
        );
        await direct.waitForFunction(
            () => document.querySelector('button[aria-label="Save All"]')?.disabled,
        );
        await peer.waitForFunction(
            () => document.querySelector('button[aria-label="Save All"]')?.disabled,
        );
        const mobile = await browser.newPage({
            locale: "fr-FR",
            viewport: { width: 390, height: 844 },
            ignoreHTTPSErrors: true,
        });
        await mobile.route(
            (url) => url.pathname === "/graph/v1.0/me",
            async (route) => {
                const response = await route.fetch();
                if (!response.ok()) return route.fulfill({ response });
                const account = await response.json();
                await route.fulfill({ response, json: { ...account, preferredLanguage: "fr" } });
            },
        );
        await login(mobile, page.url());
        const source = mobile.getByRole("region", { name: "Source" });
        const preview = mobile.getByRole("region", { name: "Aperçu Typst" });
        await mobile.locator(".typst-app").waitFor();
        assert.equal(
            await mobile.locator(".typst-app").getAttribute("aria-label"),
            "Éditeur Typst",
            await mobile.evaluate(
                () =>
                    `Web locale: ${document.documentElement.lang}, browser locale: ${navigator.language}`,
            ),
        );
        await mobile.getByRole("button", { name: "Fichiers du projet", exact: true }).waitFor();
        await mobile.getByRole("button", { name: "Tout enregistrer", exact: true }).waitFor();
        await source.waitFor();
        assert.equal(await preview.isVisible(), false);
        await mobile.getByRole("button", { name: "Aperçu PDF", exact: true }).click();
        await preview.getByRole("img", { name: "Page PDF 1" }).waitFor();
        assert.equal(await source.isVisible(), false);
        const panes = await mobile.locator(".typst-panes").boundingBox();
        const pdf = await preview.boundingBox();
        assert.ok(
            panes &&
                pdf &&
                Math.abs(panes.height - pdf.height) < 2 &&
                Math.abs(panes.width - pdf.width) < 2,
        );

        await page.goto(folder);
        await page.getByRole("button", { name: "New", exact: true }).click();
        await page.getByText("Typst document", { exact: true }).click();
        const dialog = page.getByRole("dialog");
        const name = dialog.getByRole("textbox");
        const extensionShown = (await name.inputValue()).endsWith(".typ");
        await name.fill(extensionShown ? "created.typ" : "created");
        await dialog.getByRole("button", { name: "Create", exact: true }).click();
        await page.getByRole("region", { name: "Typst editor" }).waitFor();
        assert.ok((await request("GET", "/created.typ")).ok());
    }, 90_000);

    test("shows the participant list beside the folder toggle when another account joins", async () => {
        assert.ok(browser && base);
        const owner = await browser.newPage({ ignoreHTTPSErrors: true });
        const peer = await browser.newPage({ ignoreHTTPSErrors: true });
        const headers = { authorization: await login(owner, base) };
        const username = "typst-peer-" + Date.now();
        const user = await owner.request.post(base + "/graph/v1.0/users", {
            headers,
            data: {
                displayName: "Typst Peer",
                onPremisesSamAccountName: username,
                mail: username + "@example.test",
                passwordProfile: { password },
            },
        });
        assert.ok(user.ok(), await user.text());
        const { id } = await user.json();

        try {
            const drives = await owner.request.get(base + "/graph/v1.0/me/drives", { headers });
            assert.ok(drives.ok(), await drives.text());
            const drive = (await drives.json()).value.find(
                (d: { driveType: string }) => d.driveType === "personal",
            );
            const project = drive.root.webDavUrl.replace(/\/$/, "") + "/" + username;
            assert.ok((await owner.request.fetch(project, { method: "MKCOL", headers })).ok());
            const file = await owner.request.put(project + "/participants.typ", {
                headers,
                data: "Participants",
            });
            assert.ok(file.ok(), await file.text());
            const fileId = file.headers()["oc-fileid"];
            assert.ok(fileId);
            const itemPath =
                "/graph/v1beta1/drives/" +
                encodeURIComponent(drive.id) +
                "/items/" +
                encodeURIComponent(fileId);
            const fileEditorRole = "2d00ce52-1fc2-4dbc-8b95-a73b73395f5a";
            const share = await owner.request.post(base + itemPath + "/invite", {
                headers,
                data: {
                    roles: [fileEditorRole],
                    recipients: [{ objectId: id, "@libre.graph.recipient.type": "user" }],
                },
            });
            assert.ok(share.ok(), await share.text());

            await owner.goto(
                base + "/files/spaces/personal/admin/" + username + "?view-mode=resource-table",
            );
            await owner.getByText("participants.typ", { exact: true }).dblclick();
            const editor = owner.getByRole("region", { name: "Typst editor" });
            await editor.waitFor();
            const count = editor.getByRole("button", { name: /^Participants \(/ });
            assert.equal(await count.count(), 0);

            await login(peer, base + "/files/shares/with-me?view-mode=resource-table", username);
            await peer.getByText("participants.typ", { exact: true }).dblclick();
            await count.waitFor();
            assert.equal(await count.getAttribute("aria-label"), "Participants (2)");
            assert.equal(
                await count.evaluate((button) =>
                    button.previousElementSibling?.getAttribute("aria-label"),
                ),
                "Project files",
            );
            await count.click();
            await count.and(owner.locator('[aria-expanded="true"]')).waitFor({ timeout: 5000 });
            const popover = owner.getByRole("dialog", { name: "Participants" });
            await popover.waitFor();
            assert.equal(await popover.getByRole("listitem").count(), 2);
            const names = await popover.getByRole("listitem").allTextContents();
            assert.match(names[0].trim(), /\(you\)$/);
            assert.equal(names[1].trim(), "Typst Peer");
            await popover.press("Escape");
            await popover.waitFor({ state: "hidden", timeout: 5000 });
            await peer.close();
            await count.waitFor({ state: "hidden" });
        } finally {
            await peer.close();
            await owner.request.delete(base + "/graph/v1.0/users/" + encodeURIComponent(id), {
                headers,
            });
            await owner.close();
        }
    }, 45_000);

    test("shares loaded fonts across preview, export and diagnostics with the preview hidden", async () => {
        assert.ok(browser && base);
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        let projectFontReads = 0;
        page.on("request", (request) => {
            if (request.method() === "GET" && request.url().includes("/fonts/DejaVuSansMono.ttf")) {
                projectFontReads++;
            }
        });
        const fallbackUrl =
            "https://raw.githubusercontent.com/typst/typst-assets/v0.13.1/files/fonts/LibertinusSerif-Regular.otf";
        const fallback = await page.request.get(fallbackUrl);
        assert.ok(fallback.ok(), `System font fixture returned ${fallback.status()}`);
        const projectFont = await page.request.get(
            fallbackUrl.replace("LibertinusSerif-Regular.otf", "DejaVuSansMono.ttf"),
        );
        assert.ok(projectFont.ok(), `Project font fixture returned ${projectFont.status()}`);
        await page.addInitScript(
            (base64) => {
                const query = navigator.permissions.query.bind(navigator.permissions);
                navigator.permissions.query = (descriptor) =>
                    (descriptor.name as string) === "local-fonts"
                        ? Promise.resolve({ state: "granted" } as PermissionStatus)
                        : query(descriptor);
                Object.defineProperty(window, "queryLocalFonts", {
                    value: async () => [
                        {
                            family: "Libertinus Serif",
                            blob: async () =>
                                new Blob([
                                    Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
                                ]),
                        },
                    ],
                });
            },
            (await fallback.body()).toString("base64"),
        );

        const standardRequests: string[] = [];
        await page.route(
            "https://raw.githubusercontent.com/typst/typst-assets/**",
            async (route) => {
                standardRequests.push(route.request().url());
                await route.abort();
            },
        );
        const fontGate = Promise.withResolvers<void>();
        const fontRequested = Promise.withResolvers<void>();
        await page.route(
            (url) =>
                url.hostname === "raw.githubusercontent.com" &&
                url.pathname.includes("/google/fonts/main/ofl/exo2/") &&
                url.pathname.endsWith(".ttf"),
            async (route) => {
                fontRequested.resolve();
                await fontGate.promise;
                await route.continue();
            },
        );

        try {
            const authorization = await login(page, base);
            const headers = { authorization };
            const drives = await page.request.get(base + "/graph/v1.0/me/drives", { headers });
            assert.ok(drives.ok());
            const drive = (await drives.json()).value.find(
                (d: { driveType: string }) => d.driveType === "personal",
            );
            const project = "000000-typst-fonts-" + Date.now();
            const root = drive.root.webDavUrl.replace(/\/$/, "") + "/" + project;
            assert.ok((await page.request.fetch(root, { method: "MKCOL", headers })).ok());
            assert.ok(
                (await page.request.fetch(root + "/fonts", { method: "MKCOL", headers })).ok(),
            );
            assert.ok(
                (
                    await page.request.put(root + "/fonts/DejaVuSansMono.ttf", {
                        headers,
                        data: await projectFont.body(),
                    })
                ).ok(),
            );
            assert.ok(
                (
                    await page.request.put(root + "/fonts.typ", {
                        headers,
                        data: [
                            '#text(font: "Libertinus Serif")[System font]',
                            '#text(font: "DejaVu Sans Mono")[Project font]',
                            '#text(font: "Exo 2")[Font preview]',
                        ].join("\n\n"),
                    })
                ).ok(),
            );
            await page.goto(
                base + "/files/spaces/personal/admin/" + project + "?view-mode=resource-table",
            );
            await page.getByText("fonts.typ", { exact: true }).dblclick();
            await Promise.race([
                fontRequested.promise,
                page.waitForTimeout(10_000).then(() => {
                    throw new Error("The Exo 2 font was not requested");
                }),
            ]);
            await page.locator(".textLayer").getByText("Font preview", { exact: true }).waitFor();
            const preview = page.getByRole("region", { name: "Typst preview" });
            assert.equal(await preview.getAttribute("aria-busy"), "true");

            await page.getByRole("button", { name: "Show context menu" }).click();
            const actions = page.locator("#oc-openfile-contextmenu");
            const downloadPdf = actions.getByText("Download PDF", { exact: true });
            const savePdf = actions.getByText("Save PDF", { exact: true });
            const disabled = (node: Element) =>
                node
                    .closest('button, [role="menuitem"]')
                    ?.matches(':disabled, [aria-disabled="true"]');
            assert.ok(await downloadPdf.evaluate(disabled));
            assert.ok(await savePdf.evaluate(disabled));

            fontGate.resolve();
            await page.waitForFunction(
                () =>
                    document.querySelector(".typst-preview")?.getAttribute("aria-busy") === "false",
            );
            const download = page.waitForEvent("download");
            await downloadPdf.click();
            const artifact = await download;
            const bytes = readFileSync(await artifact.path());
            assert.match(bytes.toString("latin1"), /\/BaseFont \/[^\r\n]*Exo2/i);
            assert.match(bytes.toString("latin1"), /\/BaseFont \/[^\r\n]*LibertinusSerif/i);
            assert.match(bytes.toString("latin1"), /\/BaseFont \/[^\r\n]*DejaVuSansMono/i);

            await page.getByRole("button", { name: "Show context menu" }).click();
            await savePdf.click();
            const modal = page.getByRole("dialog", { name: "Save PDF" });
            await modal.getByRole("textbox").fill("Resolved fonts");
            const saved = page.waitForResponse(
                (response) =>
                    response.request().method() === "PUT" &&
                    decodeURIComponent(response.url()).endsWith("/Resolved fonts.pdf"),
            );
            await modal.getByRole("button", { name: "Save", exact: true }).click();
            assert.ok((await saved).ok());
            const stored = await page.request.get(root + "/Resolved%20fonts.pdf", { headers });
            assert.ok(stored.ok());
            assert.deepEqual(await stored.body(), bytes);
            assert.deepEqual(standardRequests, []);

            await page.getByRole("button", { name: "PDF preview", exact: true }).click();
            await preview.waitFor({ state: "hidden" });
            await page
                .locator(".monaco-editor .view-line")
                .filter({ hasText: "Font preview" })
                .click();
            await page.keyboard.press("Control+End");
            await page.keyboard.press("Enter");
            await page.keyboard.insertText('#text(font: "No Such Family")[Unknown]');
            await page.locator(".monaco-editor .squiggly-warning").first().waitFor();
            await page.keyboard.press("Home");
            await page.keyboard.press("F8");
            const marker = page.locator(".monaco-editor .marker-widget");
            await marker
                .getByText(/unknown font family: no such family/i)
                .waitFor({ timeout: 5000 });
            await page.getByText(/Could not load fonts:.*no such family/i).waitFor();
            assert.equal(projectFontReads, 1);
            assert.ok(
                (
                    await page.request.put(root + "/fonts/DejaVuSansMono.ttf", {
                        headers,
                        data: await projectFont.body(),
                    })
                ).ok(),
            );
            const refreshedFont = page.waitForResponse(
                (response) =>
                    response.request().method() === "GET" &&
                    response.url().includes("/fonts/DejaVuSansMono.ttf"),
            );
            await page.keyboard.press("Escape");
            await page.keyboard.press("End");
            await page.keyboard.insertText(" ");
            assert.ok((await refreshedFont).ok());
            assert.equal(projectFontReads, 2);
        } finally {
            fontGate.resolve();
            await page.close();
        }
    }, 60_000);
});
