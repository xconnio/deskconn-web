<script setup lang="ts">
/**
 * Shared titlebar tab strip for TerminalPanel and TextEditor — the two apps'
 * tabs only ever differed in the dirty-dot and preview-italic decorations
 * (both optional per-tab flags here), everything else (equal-width sizing,
 * scroll chevrons, hover/active look, close button) is identical chrome.
 */
import { computed, ref, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { useTabScroll } from '@/composables/useTabScroll'

interface TabStripTab {
  id: number
  label: string
  /** Shows the amber unsaved-changes dot before the label (TextEditor only). */
  dirty?: boolean
  /** Italicizes the label for VS Code-style "preview" tabs (TextEditor only). */
  preview?: boolean
}

const props = defineProps<{
  tabs: TabStripTab[]
  activeId: number | null
  newTabTitle: string
  /** Lets tabs be dragged out (TextEditor drops them into a split pane). */
  draggableTabs?: boolean
  /** The terminal's look, deskconn-terminal's: in its theme (terminalCssVars), with tabs to drag into order. */
  terminal?: boolean
}>()

const emit = defineEmits<{
  switch: [id: number]
  close: [id: number, event?: MouseEvent]
  add: []
  'drag-start': [id: number]
  /** Of the terminal's tabs, by index. */
  move: [from: number, to: number]
  'tab-menu': [id: number, event: MouseEvent]
}>()

const draggable = computed(() => props.draggableTabs || props.terminal)
// The terminal tab being dragged, and the one it's over, by index.
const dragFrom = ref<number | null>(null)
const dragOver = ref<number | null>(null)
function onTabDragOver(index: number, e: DragEvent) {
  if (dragFrom.value === null) return
  e.preventDefault()
  dragOver.value = index
}
function onTabDrop(index: number, e: DragEvent) {
  if (dragFrom.value === null) return
  e.preventDefault()
  emit('move', dragFrom.value, index)
  endTabDrag()
}
function endTabDrag() {
  dragFrom.value = null
  dragOver.value = null
}

const { tabsListRef, tabsScrollLeft, tabsScrollMax, updateTabsScroll, scrollTabsBy, scrollTabsToEnd } = useTabScroll()

// Equal-width tabs (GNOME/Yaru style): every tab gets the same share of the
// available width, shrinking as more are added, capped between 80 and 160px.
const tabWidth = ref(160)
function updateTabsLayout() {
  updateTabsScroll()
  const el = tabsListRef.value
  if (!el) return
  const availableWidth = el.clientWidth
  const count = props.tabs.length
  tabWidth.value = count > 1 && availableWidth > 0
    ? Math.max(80, Math.min(160, Math.floor(availableWidth / count)))
    : 160
}

const tabButtonElMap = new Map<number, HTMLElement>()
function setTabButtonEl(id: number, el: Element | null) {
  if (el) tabButtonElMap.set(id, el as HTMLElement)
  else tabButtonElMap.delete(id)
}

let resizeObserver: ResizeObserver | null = null
onMounted(() => {
  updateTabsLayout()
  if (tabsListRef.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(updateTabsLayout)
    resizeObserver.observe(tabsListRef.value)
  }
})
onUnmounted(() => resizeObserver?.disconnect())

// Scroll the active tab into view whenever it changes. If it just landed at
// the end of a longer list (a brand-new tab), scroll all the way to the end
// instead of just to the tab — otherwise the "+" button right after it would
// still be left off-screen.
watch(
  () => [props.tabs.length, props.activeId] as const,
  ([len, activeId], prev) => {
    const prevLen = prev?.[0] ?? len
    nextTick(() => {
      updateTabsLayout()
      nextTick(() => {
        const isLastTab = props.tabs.length > 0 && props.tabs[props.tabs.length - 1]?.id === activeId
        if (activeId === null) return
        if (len > prevLen && isLastTab) {
          scrollTabsToEnd()
        } else {
          tabButtonElMap.get(activeId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      })
    })
  },
)

function onTabsWheel(event: WheelEvent) {
  // Tabs only scroll horizontally, but a normal mouse wheel emits vertical
  // delta — remap it so tabs scroll without needing shift held.
  if (event.deltaY === 0) return
  ;(event.currentTarget as HTMLElement).scrollBy({ left: event.deltaY })
  event.preventDefault()
}

// A prevented mousedown keeps focus where it is (the terminal/textarea), but
// it also blocks a native drag from ever starting — so draggable tabs let it
// through and switch on click instead (a drag never fires one), which also
// keeps the drag from first swapping out the tab the user is dragging beside.
function onTabMouseDown(id: number, e: MouseEvent) {
  if (!draggable.value || e.button === 1) e.preventDefault()
  if ((e.target as HTMLElement | null)?.closest('.tab-close')) return
  if (e.button === 1) {
    emit('close', id, e)
    return
  }
  if (!draggable.value) emit('switch', id)
}

function onTabDragStart(tab: TabStripTab, index: number, e: DragEvent) {
  if (props.terminal) dragFrom.value = index
  e.dataTransfer?.setData('text/plain', tab.label)
  emit('drag-start', tab.id)
}
</script>

<template>
  <div class="tab-bar" :class="{ 'tab-bar--terminal': terminal }">
    <button
      v-if="tabsScrollMax > 0"
      class="tab-scroll-btn"
      :disabled="tabsScrollLeft <= 0"
      @click="scrollTabsBy(-160)"
    ><i class="bi bi-chevron-left"></i></button>
    <div
      ref="tabsListRef"
      class="tabs-list"
      :style="{ '--tabstrip-tab-width': `${tabWidth}px` }"
      @wheel="onTabsWheel"
      @scroll="updateTabsScroll"
    >
      <button
        v-for="(tab, index) in tabs"
        :key="tab.id"
        :ref="(el) => setTabButtonEl(tab.id, el as Element | null)"
        class="tab-item"
        :class="{ 'tab-active': tab.id === activeId, 'tab-preview': tab.preview,
          'tab-drop-before': index === dragOver && dragFrom! > index,
          'tab-drop-after': index === dragOver && dragFrom! < index,
        }"
        :draggable="draggable"
        :title="terminal ? tab.label : undefined"
        @mousedown="onTabMouseDown(tab.id, $event)"
        @mouseup.prevent
        @click="draggable && emit('switch', tab.id)"
        @dragstart="onTabDragStart(tab, index, $event)"
        @dragover="onTabDragOver(index, $event)"
        @dragleave="dragOver = null"
        @drop="onTabDrop(index, $event)"
        @dragend="endTabDrag"
        @contextmenu.prevent="terminal && emit('tab-menu', tab.id, $event)"
      >
        <span v-if="tab.dirty" class="tab-dot"></span>
        <span class="tab-label">{{ tab.label }}</span>
        <span
          class="tab-close"
          role="button"
          :title="`Close ${tab.label}`"
          @click.stop="emit('close', tab.id, $event)"
        >&times;</span>
      </button>
      <button v-if="!terminal" class="tab-add" :title="newTabTitle" @click="emit('add')">+</button>
    </div>
    <button
      v-if="tabsScrollMax > 0"
      class="tab-scroll-btn"
      :disabled="tabsScrollLeft >= tabsScrollMax"
      @click="scrollTabsBy(160)"
    ><i class="bi bi-chevron-right"></i></button>
    <!-- Beside the list rather than in it, so that it never scrolls away or covers a tab. -->
    <button v-if="terminal" class="tab-add" :title="newTabTitle" @click="emit('add')">+</button>
  </div>
</template>

<style scoped>
/* No titlebar-bleed margin here on purpose — TerminalPanel (the strip's only
   content) and TextEditor (strip alongside a "Files" button) sit differently
   inside the titlebar, so each applies its own bleed margin to whichever
   element is the actual direct child of the titlebar (see their own styles). */
.tab-bar {
  display: flex;
  align-items: stretch;
  overflow: hidden;
  flex: 1 1 auto;
  min-width: 0;
}

.tabs-list {
  display: flex;
  align-items: stretch;
  flex: 1 1 auto;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  /* The strip sits in a window titlebar and its empty space is the drag
     handle. As a scroller it would otherwise claim finger drags for itself
     and cancel the window move; the chevron buttons still scroll it. */
  touch-action: none;
}
.tabs-list::-webkit-scrollbar { display: none; }

/* GNOME/Yaru style: inactive tabs blend into the bar, the active tab gets a
   lighter "pressed in" panel with a pink accent underline. Equal-width,
   shrinking to fit as more tabs are added (see tabWidth above). */
.tab-item {
  flex: 0 0 var(--tabstrip-tab-width, 160px);
  width: var(--tabstrip-tab-width, 160px);
  max-width: var(--tabstrip-tab-width, 160px);
  min-width: 80px;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px 0 10px;
  height: 32px;
  background: transparent;
  border: none;
  border-right: 1px solid rgba(255, 255, 255, 0.08);
  color: #a9a9a9;
  font-size: 0.72rem;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  transition: background 0.12s, color 0.12s;
}
.tab-item:hover { background: rgba(255, 255, 255, 0.06); color: #e2e8f0; }
.tab-item.tab-active {
  background: #4a4a4a;
  color: #fff;
  box-shadow: inset 0 -2px 0 var(--theme-accent-light);
}
.tab-item.tab-preview .tab-label { font-style: italic; }

.tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #f59e0b;
  flex-shrink: 0;
}

.tab-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
  white-space: nowrap;
}

.tab-close {
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  border-radius: 4px;
  color: inherit;
  font-size: 0.9rem;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0.4;
  transition: opacity 0.1s, background 0.1s;
  user-select: none;
}
.tab-close:hover { opacity: 1 !important; background: rgba(255, 255, 255, 0.15); }

/* width as well as flex-basis: Firefox sizes a strip that hugs its tabs (the files site's) by
   width alone, and comes out too narrow for them. */
.tab-scroll-btn {
  flex: 0 0 28px;
  width: 28px;
  height: 32px;
  padding: 0;
  background: transparent;
  border: none;
  border-right: 1px solid rgba(255, 255, 255, 0.08);
  color: #a9a9a9;
  font-size: 0.65rem;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.12s, color 0.12s;
}
.tab-scroll-btn:last-child {
  border-right: none;
  border-left: 1px solid rgba(255, 255, 255, 0.08);
}
.tab-scroll-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.06); color: #e2e8f0; }
.tab-scroll-btn:disabled { opacity: 0.25; cursor: default; }

.tab-add {
  flex: 0 0 28px;
  width: 28px;
  height: 32px;
  background: transparent;
  border: none;
  color: #a9a9a9;
  font-size: 1.1rem;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.12s, color 0.12s;
  border-radius: 4px;
  margin: 2px 2px 2px 1px;
}
.tab-add:hover { background: rgba(255, 255, 255, 0.1); color: #e2e8f0; }

/* The terminal's: pills on the terminal's own background. They shrink by CSS alone, which leaves
   the + its room. */
.tab-bar--terminal {
  --tab-height: 26px;
  align-items: center;
  gap: 2px;
}
.tab-bar--terminal .tabs-list {
  align-items: center;
  gap: 2px;
  /* No wider than its tabs, for the + to follow the last. */
  flex: 0 1 auto;
}

.tab-bar--terminal .tab-item {
  flex: 0 1 180px;
  width: 180px;
  min-width: 72px;
  max-width: none;
  height: var(--tab-height);
  gap: 4px;
  padding: 0 4px 0 10px;
  border-right: none;
  border-radius: 7px;
  color: var(--term-muted);
  font-size: 12.5px;
}
.tab-bar--terminal .tab-item:hover { background: var(--term-hover); color: var(--term-fg); }
.tab-bar--terminal .tab-item.tab-active {
  background: var(--term-active);
  color: var(--term-fg);
  box-shadow: none;
}
.tab-bar--terminal .tab-item.tab-drop-before { box-shadow: inset 2px 0 0 var(--term-fg); }
.tab-bar--terminal .tab-item.tab-drop-after { box-shadow: inset -2px 0 0 var(--term-fg); }

.tab-bar--terminal .tab-close {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  font-size: 1rem;
  opacity: 0;
}
.tab-bar--terminal .tab-active .tab-close,
.tab-bar--terminal .tab-item:hover .tab-close { opacity: 0.7; }
.tab-bar--terminal .tab-close:hover { background: var(--term-active); }

.tab-bar--terminal .tab-add,
.tab-bar--terminal .tab-scroll-btn {
  flex: 0 0 var(--tab-height);
  width: var(--tab-height);
  height: var(--tab-height);
  margin: 0;
  border: none;
  border-radius: 7px;
  color: var(--term-muted);
}
.tab-bar--terminal .tab-add:hover,
.tab-bar--terminal .tab-scroll-btn:hover:not(:disabled) { background: var(--term-hover); color: var(--term-fg); }

/* Fingers need more to hit. */
@media (pointer: coarse) {
  .tab-bar--terminal { --tab-height: 34px; }
}
</style>
