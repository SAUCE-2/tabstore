// The sidebar tree item for this id, or null.
export const treeItemIn = (tree, id) => (id ? tree?.querySelector(`[role="treeitem"][data-id="${CSS.escape(id)}"]`) : null);
