export function projectFor(openedPath: string) {
    const main = "/" + openedPath.replace(/^\/+/, "");
    return { root: parentPath(main), main };
}

export function parentPath(path: string) {
    return path.slice(0, path.lastIndexOf("/"));
}

export const virtualRoot = "/opencloud-project";

export function toVirtual(root: string, path: string) {
    // A single-file share can expose its document as "/".
    return (
        virtualRoot + (path.slice(root.length) === "/" ? "/document.typ" : path.slice(root.length))
    );
}

export function fromVirtual(root: string, path: string) {
    if (!path.startsWith(virtualRoot + "/")) return;
    const relative = path.slice(virtualRoot.length + 1);
    if (
        relative
            .split("/")
            .some(
                (segment) =>
                    !segment ||
                    segment === "." ||
                    segment === ".." ||
                    segment.includes("\\") ||
                    Array.from(segment).some((character) => character.charCodeAt(0) < 32),
            )
    )
        return;
    return root + "/" + relative;
}
