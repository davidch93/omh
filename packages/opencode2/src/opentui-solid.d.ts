// What `tui-spent.ts` uses of `@opentui/solid`. OpenCode's TUI brings that module, and installing it for its
// types alone would bring 74 packages.
declare module "@opentui/solid" {
  /** An element, or a function that gives one: it runs again once something that it read has changed. */
  type Node = object;
  export namespace JSX {
    type Element = Node | string | undefined | Element[];
  }
  export const createElement: (tag: string) => Node;
  export const insert: (parent: Node, child: JSX.Element) => void;
  export const setProp: (node: Node, name: string, value: unknown) => void;
  /** Runs `fn` now, and again once something that it read has changed. */
  export const effect: (fn: () => void) => void;
}
