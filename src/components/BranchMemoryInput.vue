<script setup lang="ts">
import { computed, ref } from 'vue'
import type { BranchMemoryOption } from '@/utils/branchContextHistory'

const props = defineProps<{
  modelValue: string
  label: string
  placeholder: string
  options: BranchMemoryOption[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  commit: []
  select: [option: BranchMemoryOption]
}>()

const open = ref(false)
const activeIndex = ref(-1)
const inputId = `branch-memory-${Math.random().toString(36).slice(2)}`
const listboxId = `${inputId}-options`

const visibleOptions = computed(() => {
  const query = props.modelValue.trim().toLocaleLowerCase()
  const options = query
    ? props.options.filter((option) =>
        `${option.value} ${option.detail}`.toLocaleLowerCase().includes(query)
      )
    : props.options
  return options.slice(0, 12)
})

const showOptions = computed(() => open.value && visibleOptions.value.length > 0)

function updateValue(event: Event) {
  const input = event.target as HTMLInputElement
  emit('update:modelValue', input.value)
  activeIndex.value = -1
  open.value = true
}

function commit() {
  emit('commit')
}

function closeAfterBlur() {
  window.setTimeout(() => {
    open.value = false
    activeIndex.value = -1
    commit()
  }, 140)
}

function pick(option: BranchMemoryOption) {
  emit('update:modelValue', option.value)
  emit('select', option)
  open.value = false
  activeIndex.value = -1
  commit()
}

function onKeydown(event: KeyboardEvent) {
  const count = visibleOptions.value.length
  if (event.key === 'ArrowDown' && count) {
    event.preventDefault()
    open.value = true
    activeIndex.value = (activeIndex.value + 1 + count) % count
    return
  }
  if (event.key === 'ArrowUp' && count) {
    event.preventDefault()
    open.value = true
    activeIndex.value = (activeIndex.value - 1 + count) % count
    return
  }
  if (event.key === 'Enter') {
    if (showOptions.value && activeIndex.value >= 0) {
      event.preventDefault()
      pick(visibleOptions.value[activeIndex.value])
    } else {
      open.value = false
      commit()
    }
    return
  }
  if (event.key === 'Escape') {
    open.value = false
    activeIndex.value = -1
  }
}
</script>

<template>
  <div class="field branch-input-field branch-memory-field" :class="{ 'branch-memory-field--open': showOptions }">
    <label class="label" :for="inputId">{{ label }}</label>
    <div class="branch-memory-combo">
      <input
        :id="inputId"
        class="control branch-memory-control"
        type="text"
        :value="modelValue"
        :placeholder="placeholder"
        autocomplete="off"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="showOptions"
        :aria-controls="listboxId"
        :aria-activedescendant="activeIndex >= 0 ? `${inputId}-option-${activeIndex}` : undefined"
        @focus="open = true"
        @input="updateValue"
        @blur="closeAfterBlur"
        @keydown="onKeydown"
      />
      <ul v-if="showOptions" :id="listboxId" class="branch-memory-options" role="listbox">
        <li v-for="(option, index) in visibleOptions" :key="option.value" role="presentation">
          <button
            :id="`${inputId}-option-${index}`"
            type="button"
            class="branch-memory-option"
            :class="{ 'branch-memory-option--active': activeIndex === index }"
            role="option"
            :aria-selected="modelValue === option.value"
            @mousedown.prevent="pick(option)"
          >
            <span class="branch-memory-option-value">{{ option.value }}</span>
            <span class="branch-memory-option-detail">
              <span v-if="option.recent" class="branch-memory-option-tag">最近</span>
              <span v-if="option.storyId" class="branch-memory-option-tag branch-memory-option-tag--story">US</span>
              <span>{{ option.detail }}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.branch-memory-field {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.label {
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
}

.branch-memory-field--open {
  z-index: 180;
}

.branch-memory-combo {
  position: relative;
}

.branch-memory-control {
  width: 100%;
  padding: 12px 38px 12px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' stroke='%2394a3b8' stroke-width='1.5' fill='none'/%3E%3C/svg%3E");
  background-color: var(--surface2);
  background-repeat: no-repeat;
  background-position: right 12px center;
  color: var(--text);
  font: inherit;
  font-size: 15px;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.branch-memory-control:focus {
  border-color: rgba(56, 189, 248, 0.55);
  box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.2);
}

.branch-memory-control::placeholder {
  color: #7f8da3;
}

.branch-memory-options {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  left: 0;
  z-index: 181;
  max-height: 288px;
  margin: 0;
  padding: 6px;
  overflow-y: auto;
  list-style: none;
  border: 1px solid rgba(148, 163, 184, 0.26);
  border-radius: 8px;
  background: #111827;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.5);
}

.branch-memory-option {
  display: grid;
  width: 100%;
  min-width: 0;
  gap: 4px;
  padding: 9px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #e5edf7;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.branch-memory-option:hover,
.branch-memory-option--active {
  background: rgba(56, 189, 248, 0.13);
}

.branch-memory-option-value {
  min-width: 0;
  overflow-wrap: anywhere;
  color: #f8fafc;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.35;
}

.branch-memory-option-detail {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  color: #9caec4;
  font-size: 11px;
  line-height: 1.4;
}

.branch-memory-option-tag {
  flex: 0 0 auto;
  padding: 1px 5px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  border-radius: 4px;
  color: #cbd5e1;
  font-size: 10px;
  font-weight: 800;
}

.branch-memory-option-tag--story {
  border-color: rgba(52, 211, 153, 0.34);
  background: rgba(16, 185, 129, 0.1);
  color: #a7f3d0;
}
</style>
