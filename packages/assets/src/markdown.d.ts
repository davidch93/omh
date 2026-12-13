// Bun's text import (`with { type: "text" }`) gives a Markdown file's content as a string.
declare module "*.md" {
  const text: string;
  export default text;
}
