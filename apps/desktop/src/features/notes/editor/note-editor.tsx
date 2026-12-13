import { NOTE_DOC_FIELD } from "@cocurdex/note-doc";
import type { NoteRecord } from "@cocurdex/shared";
import { offset } from "@floating-ui/dom";
import Collaboration from "@tiptap/extension-collaboration";
import DragHandle from "@tiptap/extension-drag-handle-react";
import { type Editor, EditorContent, useEditor } from "@tiptap/react";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { Copy, GripVertical, Lock, MessageSquarePlus } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  buildMarkdownBodyExtensions,
  focusParagraphAtStart,
  MarkdownFindBar,
  TableControls,
} from "@/components/markdown-body-editor";
import "@/components/markdown-body-editor/markdown-body-editor.css";
import { FindInDocumentButton } from "@/app/layout/find-in-document-button";
import { TitlebarIconButton } from "@/app/layout/titlebar-icon-button";
import {
  DOCUMENT_OUTLINE_CONTAINER_CLASS,
  DOCUMENT_OUTLINE_MENU_PADDING_CLASS,
  DocumentOutlineMenu,
  DocumentOutlineRail,
  useDocumentOutline,
} from "@/components/document-outline";
import { ScrollArea, Text } from "@/components/ui";
import { RelatedEntities } from "@/features/entity-links";
import { parsePdfNoteCitationHref } from "@/features/pdf-reader/pdf-note-citation";
import { openPdfAtPageAtom } from "@/features/pdf-reader/pdf-reader-store";
import { cn, useMountEffect } from "@/lib";
import { appendMarkdownToEditor } from "../append-markdown-to-editor";
import {
  flushPendingNoteBodyInsert,
  noteBodyInsertHandlerAtom,
  pendingNoteBodyInsertAtom,
} from "../note-body-insert";
import { attachNoteDocSession, createNoteDoc } from "../note-doc-session";
import {
  type ActiveNoteDoc,
  activeNoteAtom,
  activeNoteDocAtom,
  activeNoteIdAtom,
  applyNoteDocSaveAtom,
  type NoteSaveStatus,
  noteReadOnlyAtom,
  noteSaveStatusAtom,
  noteTitleEpochAtom,
  openNoteAtom,
} from "../notes-store";
import { useNoteAgentActions } from "../use-note-agent-actions";
import { FolderPlaceholder } from "./folder-placeholder";
import {
  noteContentDraftWidthAtom,
  noteContentWidthAtom,
} from "./note-content-width";
import { useDebouncedNoteRename } from "./note-editor-sync";
import { NoteTimestamps } from "./note-timestamps";
import { NoteWidthHandle } from "./note-width-handle";
import { useHideDragHandleOnLayoutShift } from "./use-hide-drag-handle-on-layout-shift";

const NOTE_LINK_PREFIX = "note://";

const BLOCK_GRIP_GAP = 0;
const TABLE_GRIP_GAP = 8;

function createDragHandlePosition() {
  const hovered = { isTable: false };
  return {
    hovered,
    config: {
      placement: "left-start" as const,
      strategy: "absolute" as const,
      middleware: [
        offset(() => ({
          mainAxis: hovered.isTable ? TABLE_GRIP_GAP : BLOCK_GRIP_GAP,
        })),
      ],
    },
  };
}

export function NoteEditor() {
  const activeNote = useAtomValue(activeNoteAtom);
  const activeNoteId = useAtomValue(activeNoteIdAtom);
  const activeNoteDoc = useAtomValue(activeNoteDocAtom);

  if (!activeNoteId) {
    return null;
  }
  if (activeNote && activeNote.kind === "folder") {
    return <FolderPlaceholder key={activeNote.id} note={activeNote} />;
  }
  if (!activeNote || activeNoteDoc?.noteId !== activeNote.id) {
    return <div className="flex-1" />;
  }
  return (
    <NoteEditorBody
      key={activeNote.id}
      note={activeNote}
      initialDoc={activeNoteDoc}
    />
  );
}

function useNoteDocSession(noteId: string, initialDoc: ActiveNoteDoc) {
  const store = useStore();
  const [doc] = useState(() => createNoteDoc(initialDoc.state));

  useMountEffect(() =>
    attachNoteDocSession(noteId, doc, {
      onStatus: (status) => {
        if (store.get(activeNoteIdAtom) === noteId) {
          store.set(noteSaveStatusAtom, status);
        }
      },
      onSaved: (saved) => store.set(applyNoteDocSaveAtom, saved),
    }),
  );

  return doc;
}

function readNoteLinkTarget(href: string): string | null {
  return href.startsWith(NOTE_LINK_PREFIX)
    ? decodeURIComponent(href.slice(NOTE_LINK_PREFIX.length)) || null
    : null;
}

function NoteEditorBody({
  note,
  initialDoc,
}: {
  note: NoteRecord;
  initialDoc: ActiveNoteDoc;
}) {
  const { t } = useTranslation("notes");
  const saveStatus = useAtomValue(noteSaveStatusAtom);
  const titleEpoch = useAtomValue(noteTitleEpochAtom);
  const setInsertHandler = useSetAtom(noteBodyInsertHandlerAtom);
  const store = useStore();
  const doc = useNoteDocSession(note.id, initialDoc);
  const [readOnly, setReadOnly] = useAtom(noteReadOnlyAtom);
  const contentWidth = useAtomValue(noteContentWidthAtom);
  const draftWidth = useAtomValue(noteContentDraftWidthAtom);
  const agentActions = useNoteAgentActions();
  const columnRef = useRef<HTMLDivElement>(null);

  const editor = useEditor({
    editable: !store.get(noteReadOnlyAtom),
    extensions: [
      ...buildMarkdownBodyExtensions(t("editor.placeholder"), {
        collaborative: true,
      }),
      Collaboration.configure({ document: doc, field: NOTE_DOC_FIELD }),
    ],
    immediatelyRender: true,
    onCreate: ({ editor: created }) => {
      const insertMarkdown = (markdown: string) =>
        appendMarkdownToEditor(created, markdown);
      setInsertHandler(() => insertMarkdown);
      flushPendingNoteBodyInsert(
        insertMarkdown,
        () => store.get(pendingNoteBodyInsertAtom),
        () => store.set(pendingNoteBodyInsertAtom, null),
      );
    },
    onDestroy: () => {
      setInsertHandler(null);
    },
    editorProps: {
      attributes: {
        class: "md-body-prose focus:outline-none min-h-full",
      },
      handleClick: (_view, _pos, event) => {
        const target = event.target;
        if (!(target instanceof Element)) {
          return false;
        }
        const anchor = target.closest("a");
        if (!(anchor instanceof HTMLAnchorElement)) {
          return false;
        }
        const attrHref = anchor.getAttribute("href") ?? "";
        const linkedNoteId = readNoteLinkTarget(attrHref);
        if (linkedNoteId) {
          event.preventDefault();
          void store.set(openNoteAtom, linkedNoteId);
          return true;
        }
        const resolvedHref = typeof anchor.href === "string" ? anchor.href : "";
        const isPdfCitation =
          attrHref.startsWith("cocurdex-pdf:") ||
          resolvedHref.startsWith("cocurdex-pdf:");
        if (!isPdfCitation) {
          return false;
        }
        event.preventDefault();
        const citation = parsePdfNoteCitationHref(
          attrHref.startsWith("cocurdex-pdf:") ? attrHref : resolvedHref,
        );
        if (citation) {
          store.set(openPdfAtPageAtom, {
            filePath: citation.filePath,
            pageNumber: citation.pageNumber,
          });
        }
        return true;
      },
    },
  });

  useMountEffect(() =>
    store.sub(noteReadOnlyAtom, () => {
      editor?.setEditable(!store.get(noteReadOnlyAtom));
    }),
  );

  const editorChromeRef = useHideDragHandleOnLayoutShift(editor);
  const [dragHandlePosition] = useState(createDragHandlePosition);
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const outline = useDocumentOutline(scrollerRef, bodyRef);
  const hasOutline = outline.headings.length > 0;

  return (
    <div
      ref={containerRef}
      data-open-note-id={note.id}
      className={cn(
        "relative flex min-h-0 flex-1",
        DOCUMENT_OUTLINE_CONTAINER_CLASS,
      )}
    >
      <ScrollArea
        ref={editorChromeRef}
        className="min-h-0 min-w-0 flex-1"
        viewportRef={scrollerRef}
        viewportProps={{ className: "flex" }}
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            ref={columnRef}
            style={{ maxWidth: draftWidth ?? contentWidth }}
            className={cn(
              "relative mx-auto flex w-full flex-1 flex-col px-10 pb-8",
              hasOutline && DOCUMENT_OUTLINE_MENU_PADDING_CLASS,
            )}
          >
            <NoteWidthHandle edge="start" columnRef={columnRef} />
            <NoteWidthHandle edge="end" columnRef={columnRef} />
            <div className="mb-4 flex flex-col">
              <div className="flex h-8 items-center gap-3">
                <NoteTitleInput
                  key={titleEpoch}
                  noteId={note.id}
                  initialTitle={note.title}
                  editor={editor}
                  readOnly={readOnly}
                />
                <SaveIndicator status={saveStatus} />
                <div className="ms-auto flex items-center gap-1">
                  <TitlebarIconButton
                    aria-label={t("agent.addToChat")}
                    onClick={() => agentActions.addToChat(note.id)}
                  >
                    <MessageSquarePlus className="size-3.5" />
                  </TitlebarIconButton>
                  <TitlebarIconButton
                    aria-label={t("agent.copyReference")}
                    onClick={() =>
                      agentActions.copyReference({
                        id: note.id,
                        title: note.title,
                      })
                    }
                  >
                    <Copy className="size-3.5" />
                  </TitlebarIconButton>
                  <TitlebarIconButton
                    aria-label={t("editor.readOnly")}
                    active={readOnly}
                    onClick={() => setReadOnly(!readOnly)}
                  >
                    <Lock className="size-3.5" />
                  </TitlebarIconButton>
                  <FindInDocumentButton />
                </div>
              </div>
              <NoteTimestamps
                createdAt={note.createdAt}
                updatedAt={note.updatedAt}
              />
            </div>
            {editor && !readOnly ? (
              <DragHandle
                editor={editor}
                computePositionConfig={dragHandlePosition.config}
                onNodeChange={({ node }) => {
                  dragHandlePosition.hovered.isTable =
                    node?.type.name === "table";
                }}
              >
                <div className="flex h-[calc(1.7*var(--text-body))] cursor-grab items-center pe-2 text-muted-foreground hover:text-foreground active:cursor-grabbing">
                  <GripVertical className="size-4" />
                </div>
              </DragHandle>
            ) : null}
            <div ref={bodyRef} className="relative flex flex-1 flex-col">
              <EditorContent editor={editor} className="relative flex-1" />
              {editor && !readOnly ? <TableControls editor={editor} /> : null}
            </div>
            <div className="border-t border-editor-border/60">
              <RelatedEntities entity={{ kind: "note", id: note.id }} />
            </div>
          </div>
        </div>
        <DocumentOutlineRail
          activeKey={outline.activeKey}
          headings={outline.headings}
        />
      </ScrollArea>
      {editor ? (
        <MarkdownFindBar editor={editor} scopeRef={containerRef} />
      ) : null}
      <DocumentOutlineMenu
        activeKey={outline.activeKey}
        headings={outline.headings}
      />
    </div>
  );
}

interface NoteTitleInputProps {
  noteId: string;
  initialTitle: string;
  editor: Editor | null;
  readOnly: boolean;
}

function NoteTitleInput({
  noteId,
  initialTitle,
  editor,
  readOnly,
}: NoteTitleInputProps) {
  const { t } = useTranslation("notes");
  const [value, setValue] = useState(initialTitle);
  const rename = useDebouncedNoteRename({ noteId });

  return (
    <input
      type="text"
      value={value}
      placeholder={t("editor.untitledPlaceholder")}
      aria-label={t("editor.titleLabel")}
      readOnly={readOnly}
      className={cn(
        "min-w-0 flex-1 bg-transparent text-title font-semibold text-foreground placeholder:text-muted-foreground focus:outline-none",
      )}
      onChange={(event) => {
        const next = event.target.value;
        setValue(next);
        rename(next);
      }}
      onKeyDown={(event) => {
        if (!editor || readOnly || event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          focusParagraphAtStart(editor.state, editor.view.dispatch);
          editor.view.focus();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          editor.commands.focus("start");
        }
      }}
    />
  );
}

function SaveIndicator({ status }: { status: NoteSaveStatus }) {
  const { t } = useTranslation("notes");
  if (status === "idle") {
    return null;
  }
  if (status === "saving") {
    return (
      <Text size="meta" tone="muted">
        {t("editor.save.saving")}
      </Text>
    );
  }
  if (status === "saved") {
    return (
      <Text size="meta" tone="muted">
        {t("editor.save.saved")}
      </Text>
    );
  }
  return (
    <Text size="meta" tone="destructive">
      {t("editor.save.error")}
    </Text>
  );
}
