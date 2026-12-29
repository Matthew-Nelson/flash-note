import { useEffect, useRef } from 'react';

/**
 * Focus for a section that switches between reading and editing: starting an edit
 * moves it to the text box, and ending one returns it to the Edit button, unless
 * it has already moved elsewhere.
 */
export function useEditFocus(isEditing: boolean) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(isEditing);

  useEffect(() => {
    if (wasEditing.current === isEditing) return;
    wasEditing.current = isEditing;
    if (isEditing) textRef.current?.focus();
    // Removing or disabling the focused control leaves focus on the body
    else if (document.activeElement === document.body) editRef.current?.focus();
  }, [isEditing]);

  return { textRef, editRef };
}
