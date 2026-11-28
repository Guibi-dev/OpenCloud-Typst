export interface TypstDiagnostic {
    package?: string;
    path?: string;
    range?: string;
    severity: string;
    message: string;
}

export function editorRange(range?: string) {
    const match = range?.match(/^(\d+):(\d+)(?:-(\d+):(\d+))?$/);
    if (!match) return;
    const [, line, column, endLine = line, endColumn = column] = match;
    return {
        startLineNumber: Number(line) + 1,
        startColumn: Number(column) + 1,
        endLineNumber: Number(endLine) + 1,
        endColumn: Number(endColumn) + 1,
    };
}
