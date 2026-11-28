import type { languages } from "monaco-editor";

export const configuration: languages.LanguageConfiguration = {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
        ["{", "}"],
        ["[", "]"],
        ["(", ")"],
    ],
    autoClosingPairs: [
        { open: "{", close: "}" },
        { open: "[", close: "]" },
        { open: "(", close: ")" },
        { open: '"', close: '"', notIn: ["string", "comment"] },
    ],
};

export const tokenizer: languages.IMonarchLanguage = {
    tokenizer: {
        root: [
            [/\/\/.*$/, "comment"],
            [/\/\*/, "comment", "@comment"],
            [/^\s*=+\s+.*$/, "keyword"],
            [/^\s*(?:[-+]|\d+\.)\s+/, "keyword"],
            [/#[{(]/, "delimiter.bracket", "@block"],
            [
                /#(?:let|set|show|import|include|if|else|for|while|return|break|continue)\b/,
                "keyword",
                "@expression",
            ],
            [/#[\w-]+(?=[(.])/, "type.identifier", "@expression"],
            [/#[\w-]+/, "variable"],
            [/\$[^$]+\$/, "number"],
            [/`+[^\x60]+`+/, "string"],
            [/<[\w:.-]+>|@[\w:.-]+/, "tag"],
            [/\*[^*]+\*|_[^_]+_/, "string"],
            [/\\./, "string.escape"],
        ],
        expression: [[/$/, "", "@pop"], { include: "@code" }],
        block: [[/[)}]/, "delimiter.bracket", "@pop"], { include: "@code" }],
        code: [
            [/\/\/.*$/, "comment"],
            [/\/\*/, "comment", "@comment"],
            [/"/, "string", "@string"],
            [/[({]/, "delimiter.bracket", "@block"],
            [/\[/, "delimiter.bracket", "@content"],
            [
                /\b(?:let|set|show|import|include|as|if|else|for|in|while|return|break|continue|and|or|not)\b/,
                "keyword",
            ],
            [/\b(?:true|false|none|auto)\b/, "constant"],
            [/\b\d+(?:\.\d+)?(?:pt|mm|cm|in|em|fr|deg|rad|%)?/, "number"],
            [/[\w-]+(?=\s*\()/, "type.identifier"],
            [/[=:,+*/<>-]/, "delimiter"],
        ],
        content: [
            [/\]/, "delimiter.bracket", "@pop"],
            [/\[/, "delimiter.bracket", "@push"],
            { include: "@root" },
        ],
        string: [
            [/[^"\\]+/, "string"],
            [/\\./, "string.escape"],
            [/"/, "string", "@pop"],
        ],
        comment: [
            [/\/\*/, "comment", "@push"],
            [/\*\//, "comment", "@pop"],
            [/./, "comment"],
        ],
    },
};
