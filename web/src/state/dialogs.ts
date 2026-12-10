// Dialogs reached from any view (stage 4 Decision 18): the app mounts each once.
import { createSignal } from "solid-js";

const [newIssue, setNewIssue] = createSignal(false);

export const newIssueOpen = (): boolean => newIssue();
export const openNewIssue = (): void => void setNewIssue(true);
export const closeNewIssue = (): void => void setNewIssue(false);
