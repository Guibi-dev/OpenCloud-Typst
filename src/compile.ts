import initWasm, {
    TypstCompilerBuilder,
    TypstFontResolverBuilder,
} from "@myriaddreamin/typst-ts-web-compiler";
import { MemoryAccessModel } from "@myriaddreamin/typst.ts/dist/esm/fs/memory.mjs";
import { FetchPackageRegistry } from "@myriaddreamin/typst.ts/dist/esm/fs/package.mjs";
import type {
    PackageResolveContext,
    PackageSpec,
} from "@myriaddreamin/typst.ts/dist/esm/internal.types.mjs";

import type { TypstDiagnostic } from "./diagnostics.ts";
import { mathFont } from "./fonts.ts";
import { virtualRoot } from "./project.ts";

export async function makeCompiler(
    getModule: () => Promise<string | BufferSource>,
    fonts: Uint8Array[],
    readFile: (path: string) => Promise<Uint8Array | undefined>,
    fetchPackage: (url: string) => Promise<Uint8Array | undefined>,
    loadFonts?: (families: string[]) => Promise<Uint8Array[]>,
) {
    const files = new Map<string, Uint8Array | undefined>();
    const missingFiles = new Set<string>();
    const packages = new Map<string, Uint8Array | undefined>();
    const missingPackages = new Set<string>();
    const mtime = new Date();

    class ProjectFiles extends MemoryAccessModel {
        override readAll(path: string) {
            if (!path.startsWith(virtualRoot + "/")) return super.readAll(path);
            if (!files.has(path)) missingFiles.add(path);
            return files.get(path);
        }
        override getMTime(path: string) {
            return path.startsWith(virtualRoot + "/") ? mtime : super.getMTime(path);
        }
    }

    class Universe extends FetchPackageRegistry {
        override pullPackageData(spec: PackageSpec) {
            const url = this.resolvePath(spec);
            if (!packages.has(url)) missingPackages.add(url);
            return packages.get(url);
        }
    }

    const access = new ProjectFiles();
    await initWasm({ module_or_path: await getModule() });
    const builder = new TypstCompilerBuilder();
    const registry = new Universe(access);
    await builder.set_package_registry(
        registry,
        function (this: PackageResolveContext, spec: PackageSpec) {
            return registry.resolve(spec, this);
        },
    );
    await builder.set_access_model(
        access,
        (path: string) => access.getMTime(path)?.getTime() ?? 0,
        () => access.isFile(),
        (path: string) => access.getRealPath(path),
        (path: string) => access.readAll(path),
    );
    await Promise.all(fonts.map((font) => builder.add_raw_font(font)));
    const compiler = await builder.build();
    const pdfFormat = 1;
    const fullDiagnostics = 3;

    return async function compile(
        main: string,
        opened: string,
        source: string,
        diagnosticsOnly = false,
        provisional?: (pdf: Uint8Array<ArrayBuffer>) => void,
        pendingFonts: string[] = [],
    ) {
        files.clear();
        files.set(opened, new TextEncoder().encode(source));

        const attempted = new Set<string>();
        const available = [...fonts];
        let previewPublished = false;
        const compileNext = async (): Promise<{
            pdf?: Uint8Array<ArrayBuffer>;
            diagnostics: TypstDiagnostic[];
        }> => {
            missingFiles.clear();
            missingPackages.clear();
            compiler.reset();
            const world = compiler.snapshot(virtualRoot, main);
            let artifact: {
                result?: Uint8Array<ArrayBuffer>;
                diagnostics?: TypstDiagnostic[];
                hasError?: boolean;
            };
            let needed: string[] = [];
            try {
                // The PDF artifact omits warnings on success. Read them from the paged compile.
                artifact = world.compile(0, fullDiagnostics) ?? {};
                const diagnostics = artifact.diagnostics ?? [];
                needed =
                    loadFonts && !missingFiles.size && !missingPackages.size
                        ? [
                              ...new Set([
                                  ...pendingFonts,
                                  ...diagnostics.flatMap(({ message }) => {
                                      const family = /^unknown font family: (.+)$/.exec(
                                          message,
                                      )?.[1];
                                      if (family) return [family];
                                      return message === "no font could be found" ||
                                          message.startsWith(
                                              "current font is not designed for math",
                                          )
                                          ? [mathFont]
                                          : [];
                                  }),
                              ]),
                          ].filter((family) => !attempted.has(family))
                        : [];
                if (
                    !diagnosticsOnly &&
                    !missingFiles.size &&
                    !missingPackages.size &&
                    artifact.hasError === false &&
                    (available.length || !loadFonts)
                ) {
                    const pdf: Uint8Array | undefined = world.get_artifact(
                        pdfFormat,
                        fullDiagnostics,
                    )?.result;
                    artifact.result = pdf && Uint8Array.from(pdf);
                }
            } finally {
                world.free();
            }
            if (needed.length && loadFonts) {
                if (artifact.result && !previewPublished) {
                    provisional?.(artifact.result);
                    previewPublished = true;
                }
                needed.forEach((family) => attempted.add(family));
                const extra = await loadFonts(needed);
                if (extra.length) {
                    available.push(...extra);
                    const resolver = new TypstFontResolverBuilder();
                    try {
                        for (const font of available) resolver.add_raw_font(font);
                    } catch (error) {
                        resolver.free();
                        throw error;
                    }
                    const book = await resolver.build();
                    try {
                        compiler.set_fonts(book);
                    } finally {
                        book.free();
                    }
                    return compileNext();
                }
            }
            if (!missingFiles.size && !missingPackages.size) {
                const unavailable = [...files]
                    .filter(([, bytes]) => !bytes)
                    .map(([path]) => ({
                        severity: "error",
                        message: `Unavailable project file: ${path.slice(virtualRoot.length)}`,
                    }));
                return {
                    pdf: artifact.result,
                    diagnostics: [...(artifact.diagnostics ?? []), ...unavailable],
                };
            }

            await Promise.all([
                ...Array.from(missingFiles, async (path) => files.set(path, await readFile(path))),
                ...Array.from(missingPackages, async (url) =>
                    packages.set(url, await fetchPackage(url)),
                ),
            ]);
            return compileNext();
        };
        return compileNext();
    };
}
