/**
 * `import.meta.main` is available at runtime on the Node line this project
 * targets, but is not declared by `@types/node@26.6.6`.
 *
 * Declared here rather than worked around with an `argv[1]` comparison, because
 * that comparison is what breaks when a CLI is invoked through a symlink, a
 * package script, or the compiled `dist/` path instead of the source path — and
 * this repo runs its CLIs both ways.
 */
declare global {
  interface ImportMeta {
    /** True when this module is the program's entry point. */
    readonly main: boolean;
  }
}

export {};
