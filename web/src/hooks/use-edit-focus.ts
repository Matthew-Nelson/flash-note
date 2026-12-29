import { useEffect, useRef } from 'react';

/**
 * Focus for a section that switches between reading and editing: starting an edit
 * moves it to the text box, and ending one returns it to the Edit button, unless
 * it has already moved elsewhere. The text box is disabled during a save, so it
 * gets focus back if the save fails, unless another section has it by then.
 */
export function useEditFocus(isEditing: boolean, isSaving = false) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const previous = useRef({ isEditing, isSaving });

  useEffect(() => {
    const { current } = previous;
    if (current.isEditing === isEditing && current.isSaving === isSaving) return;
    previous.current = { isEditing, isSaving };
    if (isSaving) return;
    const focused = document.activeElement;
    if (isEditing) {
      const section = textRef.current?.closest('section');
      const isElsewhere = focused !== document.body && !section?.contains(focused);
      if (current.isSaving && isElsewhere) return;
      textRef.current?.focus();
    }
    // Removing or disabling the focused control leaves focus on the body
    else if (focused === document.body) editRef.current?.focus();
  }, [isEditing, isSaving]);

  return { textRef, editRef };
}
