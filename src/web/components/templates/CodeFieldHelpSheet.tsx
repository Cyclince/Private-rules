import type { ReactNode, RefObject } from 'react';
import { useI18n } from '../../i18n';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../ui/sheet';

export function CodeFieldHelpSheet({
  children,
  onClose,
  trigger,
}: {
  children: ReactNode;
  onClose: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useI18n();
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="bottom"
        className="overflow-auto lg:hidden"
        data-testid="code-help-sheet"
        onCloseAutoFocus={(event) => {
          if (trigger.current) {
            event.preventDefault();
            trigger.current.focus();
          }
        }}
      >
        <SheetTitle>{t('codeHelp.title')}</SheetTitle>
        <SheetDescription className="sr-only">{t('codeHelp.empty')}</SheetDescription>
        {children}
      </SheetContent>
    </Sheet>
  );
}
