import { translate as tr } from "./language";
import { useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import type { Project } from "./projectModel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export default function ProjectDeleteButton({
  project,
  disabled,
  onDelete,
  compact = false,
}: {
  project: Project;
  disabled: boolean;
  onDelete: (project: Project) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setError("");
      }}
    >
      <DialogTrigger asChild>
        <Button
          ref={trigger}
          variant={compact ? "ghost" : "outline"}
          size={compact ? "icon" : "default"}
          className={compact ? "project-delete" : "text-destructive"}
          disabled={disabled}
          aria-label={`${tr("删除项目：")}${project.name || tr("未命名项目")}`}
          title={disabled ? tr("请先停止该项目正在运行的用例") : tr("删除项目")}
        >
          <Trash2 size={15} />
          {!compact && tr("删除当前项目")}
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (!trigger.current?.isConnected) {
            event.preventDefault();
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>(".picker-list-heading h2")
                ?.focus(),
            );
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("删除项目？")}</DialogTitle>
          <DialogDescription className="leading-relaxed break-words">
            {tr("将删除「")}
            {project.name || tr("未命名项目")}
            {tr("」及其")} {project.cases.length}{" "}
            {tr(
              "个发送用例，同时清理该项目独占的通信地址、报文配置和发送历史。此操作无法撤销。",
            )}
          </DialogDescription>
        </DialogHeader>
        {(error || disabled) && (
          <p role="alert" className="text-sm text-destructive">
            {error || tr("请先停止该项目正在运行的用例，再删除项目。")}
          </p>
        )}
        <DialogFooter>
          <Button ref={cancel} variant="outline" onClick={() => setOpen(false)}>
            {tr("取消")}
          </Button>
          <Button
            variant="destructive"
            disabled={disabled}
            onClick={() => {
              try {
                onDelete(project);
                setOpen(false);
              } catch (error) {
                setError(String(error));
              }
            }}
          >
            {tr("确认删除")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
