import React, { useId } from "react";
import clippPurpleIcon from "../../../clipp-electron-icons-bundle/clipp-purple-64.png";
import { TaskDialog, type TaskDialogProps } from "./TaskDialog";

type PairingTaskDialogProps = Pick<
  TaskDialogProps,
  "title" | "children" | "focusVersion" | "initialFocusKey" | "originKey"
> & {
  lead?: React.ReactNode;
  returnLabel: string;
  onDismiss(): void;
};

export function PairingTaskDialog({
  children,
  lead,
  onDismiss,
  returnLabel,
  ...props
}: PairingTaskDialogProps) {
  const descriptionId = useId();
  return (
    <TaskDialog
      {...props}
      descriptionId={lead ? descriptionId : undefined}
      pending={false}
      cancelLabel={returnLabel}
      onCancel={onDismiss}
      onDismiss={onDismiss}
      className="pairing-task-dialog"
      backdropClassName="pairing-task-backdrop"
      headerBrand={
        <div className="pairing-task-brand" aria-hidden="true">
          <img src={clippPurpleIcon} alt="" draggable={false} />
          <span>Clipp</span>
        </div>
      }
      headerDismiss
      showCancel={false}
    >
      {lead && (
        <p id={descriptionId} className="pairing-task-lead">
          {lead}
        </p>
      )}
      {children}
    </TaskDialog>
  );
}
