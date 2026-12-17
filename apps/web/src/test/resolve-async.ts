import { Children, type ReactElement, type ReactNode, isValidElement } from 'react';

type Component = ((props: Record<string, unknown>) => unknown) & { constructor: { name: string } };

/**
 * `renderToStaticMarkup` cannot render an async server component (the admin page frame reads the staff session). This
 * resolves only the async function components of a tree, by calling them with their props, and leaves everything else for
 * the renderer, so the markup that comes out is the same as for a synchronous tree. A test helper, not app code.
 */
export async function resolveAsync(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map((n) => resolveAsync(n)));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (typeof el.type === 'function' && (el.type as Component).constructor.name === 'AsyncFunction') {
    return resolveAsync((await (el.type as unknown as (p: unknown) => Promise<ReactNode>)(el.props)) as ReactNode);
  }
  if (el.props && 'children' in el.props && el.props.children !== undefined) {
    const kids = await Promise.all(Children.toArray(el.props.children).map((c) => resolveAsync(c)));
    return { ...el, props: { ...el.props, children: kids.length === 1 ? kids[0] : kids } } as ReactElement;
  }
  return el;
}
