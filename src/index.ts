import { AppWrapperRoute, defineWebApplication } from "@opencloud-eu/web-pkg";
import { useGettext } from "vue3-gettext";

import fileIconUrl from "../assets/icon.svg?url&no-inline";
import translations from "./translations.json";
import { typstYjsAdapter } from "./yjs";

const applicationId = "typst";

export default defineWebApplication({
    setup() {
        const language = useGettext();
        return {
            translations,
            appInfo: {
                id: applicationId,
                name: "Typst Editor",
                icon: { src: fileIconUrl },
                defaultExtension: "typ",
                extensions: [
                    {
                        extension: "typ",
                        label: () => language.$gettext("Typst Editor"),
                        icon: { src: fileIconUrl },
                        routeName: applicationId,
                        hasPriority: true,
                        newFileMenu: { menuTitle: () => language.$gettext("Typst document") },
                    },
                ],
            },
            ready({ globalProperties: { $router } }) {
                $router.beforeEach((to) => {
                    if (to.name === "external-typst-apps") {
                        return { name: applicationId, params: to.params, query: to.query };
                    }
                    if (
                        to.name === "external-apps" &&
                        (to.query.app === "Typst" || to.query.app === "Typst Editor")
                    ) {
                        const query = { ...to.query };
                        delete query.app;
                        return { name: applicationId, query };
                    }
                });
            },
            routes: [
                {
                    name: "typst-live-preview",
                    path: "/live-preview",
                    component: () => import("./LivePreview.vue"),
                    meta: { authContext: "hybrid", title: "Typst live preview" },
                },
                {
                    name: applicationId,
                    path: "/:driveAliasAndItem(.*)?",
                    component: async () => {
                        if (/^fr(?:[-_]|$)/i.test(language.current)) {
                            await import("monaco-editor/nls/lang/fr.js");
                        }
                        return AppWrapperRoute((await import("./App.vue")).default, {
                            applicationId,
                            fileContentOptions: { responseType: "text" },
                            disableAutoSave: true,
                            yjs: { makeAdapter: () => typstYjsAdapter },
                        });
                    },
                    meta: { authContext: "hybrid", title: "Typst Editor", patchCleanPath: true },
                },
            ],
        };
    },
});
