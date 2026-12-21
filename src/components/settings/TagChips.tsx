/**
 * 可拖动排序的胶囊列表（dnd-kit），用来编辑预设里的识别内容标签和关键词。
 *
 * 与重命名页的胶囊的区别：
 * - 这里是「编辑」：可以拖动排序，右边多一个 ×，点 × 删除；
 * - 重命名页是「选择」：点一下选中 / 取消。
 *
 * 拖动：指针移动超过 6px 才开始（点 × 或轻点不会误触发拖动）；
 * 另有键盘排序 —— 聚焦胶囊后按空格 / 回车拿起，方向键移动，再按一次放下。
 * 标签允许重复，不能用文字当 id；用跟随条目的稳定 id 保证拖动排序动画正确。
 */

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { X } from "lucide-react";
import { useRef, useState } from "react";

const screenReaderInstructions = {
  draggable: "按空格键或回车键拿起标签，用方向键移动，再按一次放下，按 Esc 取消。",
};

type Props = {
  items: string[];
  onChange: (next: string[]) => void;
  /** 列表的无障碍名称 */
  label: string;
};

export function TagChips({ items, onChange, label }: Props) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [activeId, setActiveId] = useState<number | null>(null);

  // 胶囊允许重复，不能用文本当 id；但用「位置」当 id 会让 dnd-kit 永远看不到重排，
  // 释放后动画错乱。这里给每个条目分配一个跟随条目的稳定唯一 id。
  const idCounterRef = useRef(0);
  const prevItemsRef = useRef<string[]>([]);
  const idsRef = useRef<number[]>([]);

  let ids: number[];
  // 同一引用的 items 直接复用已分配的 ids，保持引用稳定，避免 dnd-kit 误判为每次都在重排
  if (items === prevItemsRef.current && idsRef.current.length === items.length) {
    ids = idsRef.current;
  } else {
    const prevItems = prevItemsRef.current;
    const prevIds = idsRef.current;
    if (prevItems.length !== items.length) {
      ids = items.map(() => idCounterRef.current++);
    } else {
      const used = new Set<number>();
      ids = new Array(items.length);
      let ok = true;
      for (let i = 0; i < items.length; i++) {
        let j = -1;
        for (let k = 0; k < prevItems.length; k++) {
          if (!used.has(k) && prevItems[k] === items[i]) {
            j = k;
            break;
          }
        }
        if (j >= 0) {
          used.add(j);
          ids[i] = prevIds[j];
        } else {
          ok = false;
          break;
        }
      }
      if (!ok || used.size !== prevItems.length) {
        ids = items.map(() => idCounterRef.current++);
      }
    }
    prevItemsRef.current = items;
    idsRef.current = ids;
  }

  const activeText = activeId === null ? null : items[ids.indexOf(activeId)] ?? null;

  const onDragStart = ({ active }: DragStartEvent) => setActiveId(Number(active.id));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    const from = ids.indexOf(Number(active.id));
    const to = ids.indexOf(Number(over?.id));
    if (from < 0 || to < 0 || from === to) return;
    onChange(arrayMove(items, from, to));
  };
  const onDragCancel = () => setActiveId(null);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
      accessibility={{ screenReaderInstructions }}
    >
      <SortableContext items={ids} strategy={rectSortingStrategy}>
        <div className="chip-row tag-row" role="list" aria-label={label}>
          {items.map((text, i) => (
            <TagChip
              key={ids[i]}
              id={ids[i]}
              text={text}
              onDelete={() => onChange(items.filter((_, k) => k !== i))}
            />
          ))}
        </div>
      </SortableContext>
      <DragOverlay>
        {activeText !== null ? (
          <div className="tag-chip tag-chip--overlay" style={{ maxWidth: "none", width: "max-content" }}>
            <span className="tag-chip-text">{activeText}</span>
            <span style={{ width: 22, flexShrink: 0 }} aria-hidden />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

type TagChipProps = {
  id: number;
  text: string;
  onDelete: () => void;
};

function TagChip({ id, text, onDelete }: TagChipProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id });
  const deleteLabel = `删除 ${text}`;

  return (
    <div
      ref={setNodeRef}
      className="tag-chip"
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
        opacity: isDragging ? 0 : 1,
      }}
      {...attributes}
      {...listeners}
    >
      <span className="tag-chip-text">{text}</span>
      <button
        type="button"
        className="tag-chip-x"
        aria-label={deleteLabel}
        title={deleteLabel}
        // 不让按下冒泡到胶囊：点 × 就只是删除，不会顺手开始一次拖动
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onDelete}
      >
        <X size={14} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}
