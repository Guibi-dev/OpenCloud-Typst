const source = "https://raw.githubusercontent.com/google/fonts/main/";
const standard = "https://raw.githubusercontent.com/typst/typst-assets/v0.13.1/files/fonts/";
export const defaultFont = "libertinus serif";
export const mathFont = "new computer modern math";
const standardFiles: Record<string, string[]> = {
    [defaultFont]: ["Regular", "Bold", "Italic", "BoldItalic", "Semibold", "SemiboldItalic"].map(
        (style) => `LibertinusSerif-${style}.otf`,
    ),
    [mathFont]: ["Regular", "Bold", "Book"].map((style) => `NewCMMath-${style}.otf`),
    "new computer modern": ["Regular", "Bold", "Italic", "BoldItalic"].map(
        (style) => `NewCM10-${style}.otf`,
    ),
    "dejavu sans mono": [
        "DejaVuSansMono.ttf",
        "DejaVuSansMono-Bold.ttf",
        "DejaVuSansMono-Oblique.ttf",
        "DejaVuSansMono-BoldOblique.ttf",
    ],
};

interface LocalFace {
    family: string;
    blob(): Promise<Blob>;
}

const localFontApi = globalThis as typeof globalThis & {
    queryLocalFonts?: () => Promise<LocalFace[]>;
};
export const canUseLocalFonts = () => typeof localFontApi.queryLocalFonts === "function";

export function createFontLoader() {
    let localFaces: LocalFace[] = [];
    const localCache = new WeakMap<LocalFace, Promise<ArrayBuffer>>();
    const cache = new Map<string, Promise<ArrayBuffer[]>>();
    const loaded = new Map<string, ArrayBuffer[]>();
    let fallback: Promise<ArrayBuffer[]> | undefined;

    async function enableLocalFonts() {
        if (!localFontApi.queryLocalFonts) return false;
        try {
            localFaces = await localFontApi.queryLocalFonts();
            loaded.clear();
            return true;
        } catch {
            return false;
        }
    }

    async function readLocal(family: string) {
        return successful(
            localFaces
                .filter((face) => face.family.toLowerCase() === family)
                .map((face) => {
                    let bytes = localCache.get(face);
                    if (!bytes) {
                        bytes = face.blob().then((blob) => blob.arrayBuffer());
                        localCache.set(face, bytes);
                    }
                    return bytes;
                }),
        );
    }

    async function load(family: string) {
        const faces = localFaces;
        const local = await readLocal(family);
        if (local.length) {
            if (faces === localFaces) loaded.set(family, local);
            return local;
        }
        let remote = cache.get(family);
        if (!remote) {
            remote = loadRemote(family);
            cache.set(family, remote);
            void remote.then((fonts) => {
                if (!fonts.length) cache.delete(family);
            });
        }
        const fonts = await remote;
        if (fonts.length && faces === localFaces) loaded.set(family, fonts);
        return fonts;
    }

    async function initial(hasProjectFonts: boolean) {
        const previous = [...loaded.values()].flat();
        const fallbackFamilies = new Set([
            defaultFont,
            "times new roman",
            "dejavu serif",
            "liberation serif",
            "noto serif",
            "georgia",
            "arial",
            ...localFaces.map(({ family }) => family.toLowerCase()),
        ]);
        const families = [...fallbackFamilies].filter(
            (family) =>
                !loaded.has(family) &&
                localFaces.some((face) => face.family.toLowerCase() === family),
        );
        async function firstAvailable(index: number): Promise<ArrayBuffer[] | undefined> {
            if (index >= families.length) return;
            const fonts = await readLocal(families[index]);
            return fonts.length ? fonts : firstAvailable(index + 1);
        }
        const local = await firstAvailable(0);
        if (local) return { fonts: [...local, ...previous], pending: [] };
        if (hasProjectFonts || previous.length) return { fonts: previous, pending: [] };
        fallback ??= successful([readBytes(standard + standardFiles[defaultFont][0])]);
        const fonts = await fallback;
        if (!fonts.length) fallback = undefined;
        return { fonts, pending: [defaultFont] };
    }

    return { enableLocalFonts, initial, load };
}

async function successful<T>(jobs: Promise<T>[]): Promise<T[]> {
    return (await Promise.allSettled(jobs)).flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
    );
}

function fetchFont(url: string) {
    return fetch(url, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(8000),
    });
}

async function readBytes(url: string) {
    const response = await fetchFont(url);
    if (!response.ok) throw new Error(`Font unavailable (${response.status})`);
    return response.arrayBuffer();
}

async function loadRemote(family: string) {
    const files = standardFiles[family];
    if (Array.isArray(files)) return successful(files.map((file) => readBytes(standard + file)));

    // Google Fonts publishes the original TrueType files and their names in METADATA.pb.
    const directory = family.replace(/[^a-z0-9]/g, "");
    if (!directory || directory.length > 100) return [];
    const match = await Promise.any(
        ["ofl", "apache", "ufl"].map(async (license) => {
            const root = `${source}${license}/${directory}/`;
            try {
                const response = await fetchFont(root + "METADATA.pb");
                if (!response.ok) throw new Error("Font metadata unavailable");
                const metadata = await response.text();
                if (/^name: "([^"]+)"/m.exec(metadata)?.[1].toLowerCase() !== family)
                    throw new Error("Font family does not match");
                const filenames = new Set(
                    Array.from(
                        metadata.matchAll(/^\s*filename: "([^"/\\]+\.ttf)"$/gm),
                        (match) => match[1],
                    ),
                );
                if (!filenames.size) throw new Error("Font files unavailable");
                return { root, filenames };
            } catch {
                throw new Error("Font metadata unavailable");
            }
        }),
    ).catch(() => undefined);
    return match
        ? successful(
              [...match.filenames].map((name) => readBytes(match.root + encodeURIComponent(name))),
          )
        : [];
}
