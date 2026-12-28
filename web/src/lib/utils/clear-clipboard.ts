/**
 * Empty the clipboard, which may hold a copied note (Rule 4). False when the
 * browser refuses or has no clipboard API, so whoever signed out can be told.
 */
export async function clearClipboard(): Promise<boolean> {
  try {
    await navigator.clipboard.writeText('');
    return true;
  } catch {
    return false;
  }
}
