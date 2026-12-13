import { useSetAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  addNoteToChatAtom,
  copyNoteAgentReference,
  copyNoteMarkdown,
} from "./note-agent-handoff";

export function useNoteAgentActions() {
  const { t } = useTranslation("notes");
  const addNoteToChat = useSetAtom(addNoteToChatAtom);

  const fail = () => toast.error(t("agent.failed"));

  return {
    addToChat: (id: string) => {
      void addNoteToChat(id)
        .then((added) => {
          if (!added) fail();
        })
        .catch(fail);
    },
    copyReference: (note: { id: string; title: string }) => {
      void copyNoteAgentReference(note)
        .then(() => toast.success(t("agent.referenceCopied")))
        .catch(fail);
    },
    copyId: (id: string) => {
      void navigator.clipboard
        .writeText(id)
        .then(() => toast.success(t("agent.idCopied")))
        .catch(fail);
    },
    copyMarkdown: (id: string) => {
      void copyNoteMarkdown(id)
        .then((copied) =>
          copied ? toast.success(t("agent.markdownCopied")) : fail(),
        )
        .catch(fail);
    },
  };
}
