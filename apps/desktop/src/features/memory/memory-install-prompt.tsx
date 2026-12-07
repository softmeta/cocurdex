import { withMemoryProvider } from "@cocurdex/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Text,
} from "@/components/ui";
import { desktopApi } from "@/lib";
import { revalidateMemory, useMemoryStatus } from "./memory-queries";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Starts the download the user agreed to and reports how it ended. */
export function useMemoryProviderInstall() {
  const { t } = useTranslation("memory");
  return async () => {
    try {
      const result = await desktopApi.installMemoryProvider();
      if (result.installed) toast.success(t("settings.installReady"));
      else toast.error(result.message ?? t("settings.installFailed"));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      void revalidateMemory().catch(() => undefined);
    }
  };
}

/**
 * Asks before Cocurdex downloads the chosen memory library. Nothing is
 * downloaded until the user picks Install here or in Settings > Memory.
 */
export function MemoryInstallPrompt() {
  const { t } = useTranslation("memory");
  const { data: status } = useMemoryStatus();
  const install = useMemoryProviderInstall();
  const [answering, setAnswering] = useState(false);
  const provider = status?.settings.enabled ? status.provider : null;
  const pending = provider?.install ?? null;
  if (!status || !provider || !pending || pending.deferred || answering) {
    return null;
  }

  const name = provider.id;
  const answer = async (action: () => Promise<unknown>) => {
    setAnswering(true);
    try {
      await action();
      await revalidateMemory();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setAnswering(false);
    }
  };

  return (
    <Dialog disablePointerDismissal open>
      <DialogContent showCloseButton={false} size="alert">
        <DialogHeader>
          <DialogTitle>
            {t(
              pending.kind === "update"
                ? "installPrompt.updateTitle"
                : "installPrompt.title",
              { name, version: pending.version },
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              pending.kind === "update"
                ? "installPrompt.updateDescription"
                : name === "rsrs"
                  ? "installPrompt.rsrsDescription"
                  : "installPrompt.description",
              { name },
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          <Text size="meta" tone="muted">
            {t("installPrompt.source")}
          </Text>
          <Text className="break-all" size="meta">
            {pending.source}
          </Text>
          <Text size="meta" tone="muted">
            {t("installPrompt.location")}
          </Text>
          <Text className="break-all" size="meta">
            {pending.location}
          </Text>
        </div>
        <DialogFooter className="flex-col gap-2 sm:flex-col">
          <Button
            className="w-full"
            size="lg"
            onClick={() => void answer(install)}
          >
            {t(
              pending.kind === "update"
                ? "installPrompt.update"
                : "installPrompt.install",
            )}
          </Button>
          <Button
            className="w-full"
            size="lg"
            variant="outline"
            onClick={() =>
              void answer(() =>
                desktopApi.setMemorySettings(
                  withMemoryProvider(status.settings, null),
                ),
              )
            }
          >
            {t("installPrompt.builtInOnly")}
          </Button>
          <Button
            className="w-full"
            size="lg"
            variant="ghost"
            onClick={() =>
              void answer(() => desktopApi.deferMemoryProviderInstall())
            }
          >
            {t("installPrompt.notNow")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
