import { nodeIdOf, type WebTemplateTreeNode } from '../canonicalComposition';

/**
 * A template can tell two elements with the same at-code apart by a name from
 * the archetype's own terms, like "Clinical interpretation" and "Rhythm" of a
 * pulse. Such a name is stored as a code, and EHRbase refuses the plain text.
 * Its WebTemplate shows only the text, the example document it generates for
 * every template has both.
 */
const FIXED_NAME = /\[at[\d.]+(?: and |,).*'\](?:\/value)?$/;
const ARCHETYPE = /openEHR-[\w-]+\.[\w-]+\.v\d+/g;

/** Whether the names of a template can need a code at all. */
export function hasFixedNames(node: WebTemplateTreeNode): boolean {
  return FIXED_NAME.test(node.aqlPath ?? '') || (node.children ?? []).some(hasFixedNames);
}

/** The tree with the code of every such name, taken from an example document. */
export function withNameCodes(tree: WebTemplateTreeNode, example: unknown): WebTemplateTreeNode {
  // At-codes and terms belong to an archetype, so they are unique within one.
  const codes = new Map<string, string>();
  const read = (part: unknown, archetype: string | undefined): void => {
    if (typeof part !== 'object' || part === null) return;
    const { archetype_node_id: id, name } = part as { archetype_node_id?: string; name?: { value?: string; defining_code?: { code_string: string } } };
    const own = id?.match(ARCHETYPE)?.[0] ?? archetype;
    if (name?.defining_code) codes.set(JSON.stringify([own, id, name.value]), name.defining_code.code_string);
    Object.values(part).forEach((child) => read(child, own));
  };
  read(example, undefined);

  const mark = (node: WebTemplateTreeNode): WebTemplateTreeNode => {
    const nameCode = codes.get(JSON.stringify([node.aqlPath?.match(ARCHETYPE)?.pop(), nodeIdOf(node), node.name]));
    return { ...node, ...(nameCode ? { nameCode } : {}), ...(node.children ? { children: node.children.map(mark) } : {}) };
  };
  return codes.size ? mark(tree) : tree;
}
