let appState = {
    memberName: "",
    role: "",
    effortSum: 0,
    tasks: [],
    dates: getCurrentMonthDates()
};

function getCurrentMonthDates() {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = today.getMonth();
    const daysInMonth = new Date(yyyy, mm + 1, 0).getDate();
    const dates = [];
    for (let d = 1; d <= daysInMonth; d++) {
        const dd = String(d).padStart(2, '0');
        const mmStr = String(mm + 1).padStart(2, '0');
        dates.push(`${yyyy}-${mmStr}-${dd}`);
    }
    return dates;
}

let _pendingEditIndex = null;
let _lastDeletedTask = null;
let _undoDeleteTimer = null;

const DEFAULT_ACTIVITY_ID = parseInt(document.body.dataset.defaultActivityId || "9", 10) || 9;

let _dragCounter = 0;
/** @type {Array<{issue_id: string, spent_on: string, web_hours: number, redmine_hours: number|null, delta: number|null, is_same: boolean, error?: string, resolution: 'same'|'update_web'|'accept_redmine'|'unresolved'}>} */
let checkDiffRows = [];
let _checkDiffInProgress = false;
let _checkDiffResolveInProgress = false;
let _expandedCheckDiffErrors = new Set();
let _collapsedCheckDiffEntries = new Set();
let _mutatingCheckDiffEntryActions = new Map();

function makeDiffKey(issueId, spentOn) {
    return `${String(issueId || '').trim()}__${String(spentOn || '').trim()}`;
}

function getTaskSnapshotsForIssueDate(issueId, spentOn) {
    const snapshots = [];
    appState.tasks.forEach((task, taskIndex) => {
        if (String(task.taskId || '').trim() !== String(issueId)) return;
        snapshots.push({
            taskIndex,
            hours: parseFloat(task.dayEntries[spentOn] || 0) || 0
        });
    });
    return snapshots;
}

function buildPendingCheckDiffRows(entries) {
    const grouped = new Map();
    entries.forEach((entry) => {
        const issueId = String(entry.issue_id || '').trim();
        const spentOn = String(entry.spent_on || '').trim();
        if (!issueId || !spentOn) return;
        const key = makeDiffKey(issueId, spentOn);
        const current = grouped.get(key) || {
            issue_id: issueId,
            spent_on: spentOn,
            web_hours: 0,
            redmine_hours: null,
            delta: null,
            is_same: false,
            redmine_entries: [],
            status: 'pending',
            original_web_hours: 0,
            web_task_snapshots: getTaskSnapshotsForIssueDate(issueId, spentOn),
            resolution: 'unresolved'
        };
        current.web_hours += parseFloat(entry.hours || 0) || 0;
        current.original_web_hours = current.web_hours;
        grouped.set(key, current);
    });
    return Array.from(grouped.values());
}

function updateSummaryMetrics() {
    const missingEl = document.getElementById('summary-missing-issue');
    if (!missingEl) return;
    const missingIssueCount = appState.tasks.filter((task) => !String(task.taskId || '').trim()).length;
    missingEl.innerText = String(missingIssueCount);
}

function clearCheckDiffState() {
    checkDiffRows = [];
    renderCheckDiffRows();
    renderInlineDiffIndicators();
    hideDiffPopover();
    updateSyncActionButtons();
}

function generateEntryId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
    }
    return `entry_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

document.addEventListener('DOMContentLoaded', () => {
    const csvFileInput = document.getElementById('csv-file');
    const btnUpload = document.getElementById('btn-upload');
    const syncForm = document.getElementById('sync-form');
    const btnAddTask = document.getElementById('btn-add-task');
    const undoBtn = document.getElementById('btn-undo-delete');
    const apiKeyInput = document.getElementById('api-key-value');
    const btnToggleApiKey = document.getElementById('btn-toggle-api-key');
    const btnCheckDiff = document.getElementById('btn-check-diff');
    const btnResolveCheckDiff = document.getElementById('btn-check-diff-resolve');

    btnUpload.addEventListener('click', () => csvFileInput.click());
    document.getElementById('csv-file-name').addEventListener('click', () => csvFileInput.click());
    csvFileInput.addEventListener('change', () => {
        const file = csvFileInput.files[0];
        if (file) {
            setCsvFileNameDisplay(file.name);
            uploadCsvFile(file);
        }
    });
    initCsvDragAndDrop();
    
    // Luồng Check & Sync mới
    if (syncForm) {
        syncForm.addEventListener('submit', (e) => {
            handleSync(e);
        });
    }

    if (btnAddTask) {
        btnAddTask.addEventListener('click', handleAddTask);
    }
    if (undoBtn) {
        undoBtn.addEventListener('click', handleUndoDeleteTask);
    }

    if (btnCheckDiff) {
        btnCheckDiff.addEventListener('click', handleCheckDiff);
    }
    if (btnResolveCheckDiff) {
        btnResolveCheckDiff.addEventListener('click', handleResolveCheckDiff);
    }

    const checkDiffOverlay = document.getElementById('check-diff-overlay');
    if (checkDiffOverlay) {
        checkDiffOverlay.addEventListener('click', (event) => {
            if (event.target === checkDiffOverlay) {
                setCheckDiffOverlayVisible(false);
            }
        });
    }
    const btnCheckDiffClose = document.getElementById('btn-check-diff-close');
    if (btnCheckDiffClose) {
        btnCheckDiffClose.addEventListener('click', () => {
            setCheckDiffOverlayVisible(false);
        });
    }

    if (btnToggleApiKey && apiKeyInput) {
        btnToggleApiKey.addEventListener('click', () => {
            const isPassword = apiKeyInput.type === 'password';
            apiKeyInput.type = isPassword ? 'text' : 'password';
            btnToggleApiKey.innerHTML = isPassword ? '<i class="bi bi-eye-slash"></i>' : '<i class="bi bi-eye"></i>';
            apiKeyInput.focus();
            apiKeyInput.setSelectionRange(apiKeyInput.value.length, apiKeyInput.value.length);
        });
    }

    initHostSelect();
    initApiKeySelect();

    updateCurrentMonthLabel();

    // Render initial app state
    renderApp();
    updateSyncActionButtons();

    // Add task confirm modal
    document.getElementById('btn-confirm-add-task').addEventListener('click', () => {
        const newId = document.getElementById('add-task-id').value.trim();
        const newName = document.getElementById('add-task-name').value.trim();
        if (!newId || !newName) {
            showToast('Lỗi', 'Vui lòng nhập đầy đủ thông tin.', 'warning');
            return;
        }
        appState.tasks.push({
            taskId: newId,
            taskName: newName,
            taskUrl: `#`,
            totalHours: 0,
            dayEntries: {}
        });
        if (appState.dates.length === 0) {
            appState.dates = getCurrentMonthDates();
        }
        bootstrap.Modal.getInstance(document.getElementById('addTaskModal')).hide();
        renderApp();
        clearCheckDiffState();
        showToast('Thành công', 'Đã thêm công việc mới.', 'success');
    });

    document.getElementById('addTaskModal').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            document.getElementById('btn-confirm-add-task').click();
        }
    });

    document.getElementById('addTaskModal').addEventListener('show.bs.modal', () => {
        document.getElementById('add-task-id').value = '';
        document.getElementById('add-task-name').value = '';
    });

    document.getElementById('addTaskModal').addEventListener('shown.bs.modal', () => {
        document.getElementById('add-task-id').focus();
    });

    // Edit save modal
    document.getElementById('btn-save-edit').addEventListener('click', () => {
        if (_pendingEditIndex !== null) {
            const newId = document.getElementById('edit-task-id').value.trim();
            const newName = document.getElementById('edit-task-name').value.trim();
            if (!newId || !newName) {
                showToast('Lỗi', 'Vui lòng nhập đầy đủ thông tin.', 'warning');
                return;
            }
            appState.tasks[_pendingEditIndex].taskId = newId;
            appState.tasks[_pendingEditIndex].taskName = newName;
            _pendingEditIndex = null;
            bootstrap.Modal.getInstance(document.getElementById('editTaskModal')).hide();
            renderApp();
            clearCheckDiffState();
        }
    });

    // Add column hover effect
    const tableContainer = document.getElementById('table-container');
    if (tableContainer) {
        tableContainer.addEventListener('mouseover', (e) => {
            const td = e.target.closest('td, th');
            if (!td) return;
            const table = td.closest('table');
            if (!table) return;
            
            const colIdx = td.cellIndex;
            const rows = table.rows;
            for (let i = 0; i < rows.length; i++) {
                if (rows[i].cells[colIdx]) {
                    rows[i].cells[colIdx].classList.add('col-hover');
                }
            }
        });
        
        tableContainer.addEventListener('mouseout', (e) => {
            const td = e.target.closest('td, th');
            if (!td) return;
            const table = td.closest('table');
            if (!table) return;
            
            const colIdx = td.cellIndex;
            const rows = table.rows;
            for (let i = 0; i < rows.length; i++) {
                if (rows[i].cells[colIdx]) {
                    rows[i].cells[colIdx].classList.remove('col-hover');
                }
            }
        });
    }
});

function handleAddTask() {
    new bootstrap.Modal(document.getElementById('addTaskModal')).show();
}

const HOST_STORAGE_KEY = 'redmine_log_time.host';

/** Host đang chọn; undefined khi server không chạy client JPrep (không có ô chọn host). */
let _activeHost;

function getHostOptions() {
    return Array.from(document.querySelectorAll('#host-menu [data-host]'));
}

function renderHostSelect() {
    getHostOptions().forEach(option => {
        const isActive = option.dataset.host === _activeHost;
        option.classList.toggle('is-active', isActive);
        option.querySelector('i').className = `bi ${isActive ? 'bi-check-lg' : 'bi-hdd-network'}`;
        if (isActive) {
            document.getElementById('host-select-label').textContent = option.querySelector('.api-key-option-name').textContent;
        }
    });
}

function selectHost(host) {
    if (host === _activeHost) return;
    if (_checkDiffInProgress || _checkDiffResolveInProgress || _mutatingCheckDiffEntryActions.size > 0) {
        showToast('Thông báo', 'Đang xử lý với Redmine, vui lòng đổi host sau khi hoàn tất.', 'warning');
        return;
    }
    _activeHost = host;
    try {
        localStorage.setItem(HOST_STORAGE_KEY, host);
    } catch (_) {
        // Storage bị chặn: host chỉ giữ trong phiên này
    }
    renderHostSelect();
    // Kết quả check thuộc về host cũ, không được dùng để đồng bộ sang host mới
    clearCheckDiffState();
}

function initHostSelect() {
    const options = getHostOptions();
    if (options.length === 0) return;
    let saved = null;
    try {
        saved = localStorage.getItem(HOST_STORAGE_KEY);
    } catch (_) {
        // Storage bị chặn: dùng host mặc định
    }
    const initial = options.find(option => option.dataset.host === saved) || options[0];
    _activeHost = initial.dataset.host;
    renderHostSelect();
    options.forEach(option => {
        option.addEventListener('click', () => selectHost(option.dataset.host));
    });
}

const API_KEY_STORAGE_KEY = 'redmine_log_time.apiKeys';

/** @type {{activeId: string|null, items: Array<{id: string, name: string, key: string}>}} */
let apiKeyStore = { activeId: null, items: [] };
let _pendingApiKeyEditId = null;

function loadApiKeyStore() {
    try {
        const parsed = JSON.parse(localStorage.getItem(API_KEY_STORAGE_KEY) || 'null');
        if (parsed && Array.isArray(parsed.items)) {
            apiKeyStore = {
                activeId: parsed.activeId || null,
                items: parsed.items.filter(it => it && it.id && it.key)
            };
        }
    } catch (_) {
        // Storage bị chặn hoặc dữ liệu hỏng: dùng store rỗng
    }
    if (!apiKeyStore.items.some(it => it.id === apiKeyStore.activeId)) {
        apiKeyStore.activeId = null;
    }
}

function saveApiKeyStore() {
    try {
        localStorage.setItem(API_KEY_STORAGE_KEY, JSON.stringify(apiKeyStore));
    } catch (_) {
        showToast('Cảnh báo', 'Không lưu được API key vào trình duyệt.', 'warning');
    }
}

function getActiveApiKey() {
    const item = apiKeyStore.items.find(it => it.id === apiKeyStore.activeId);
    return item ? item.key : '';
}

function maskApiKey(key) {
    const text = String(key || '');
    if (text.length <= 8) return '*'.repeat(text.length);
    return `${text.slice(0, 4)}…${text.slice(-4)}`;
}

function renderApiKeySelect() {
    const label = document.getElementById('api-key-select-label');
    const menu = document.getElementById('api-key-menu');
    const active = apiKeyStore.items.find(it => it.id === apiKeyStore.activeId);
    label.textContent = active ? active.name : 'Chọn API key';

    const options = apiKeyStore.items.map(it => {
        const isActive = it.id === apiKeyStore.activeId;
        return `
        <li>
            <div class="dropdown-item api-key-option ${isActive ? 'is-active' : ''}" role="button" tabindex="0" data-action="select" data-id="${escapeAttr(it.id)}">
                <span class="api-key-option-icon"><i class="bi ${isActive ? 'bi-check-lg' : 'bi-key'}"></i></span>
                <span class="api-key-option-text">
                    <span class="api-key-option-name">${escapeHtml(it.name)}</span>
                    <span class="api-key-option-mask">${escapeHtml(maskApiKey(it.key))}</span>
                </span>
                <span class="api-key-option-actions">
                    <button type="button" class="api-key-action" data-action="edit" data-id="${escapeAttr(it.id)}" title="Sửa" aria-label="Sửa API key">
                        <i class="bi bi-pencil"></i>
                    </button>
                    <button type="button" class="api-key-action api-key-action--danger" data-action="delete" data-id="${escapeAttr(it.id)}" title="Xóa" aria-label="Xóa API key">
                        <i class="bi bi-trash3"></i>
                    </button>
                </span>
            </div>
        </li>`;
    }).join('');
    menu.innerHTML = `${options || '<li class="api-key-empty">Chưa có API key nào</li>'}
        <li><hr class="dropdown-divider"></li>
        <li>
            <button type="button" class="dropdown-item api-key-option api-key-add" data-action="add">
                <span class="api-key-option-icon"><i class="bi bi-plus-lg"></i></span>
                <span>Thêm API key</span>
            </button>
        </li>`;
}

function openApiKeyModal(editId) {
    const item = apiKeyStore.items.find(it => it.id === editId);
    _pendingApiKeyEditId = item ? item.id : null;
    document.getElementById('api-key-modal-title').textContent = item ? 'Sửa API key' : 'Thêm API key';
    document.getElementById('api-key-name').value = item ? item.name : '';
    document.getElementById('api-key-value').value = '';
    document.getElementById('api-key-value-help').hidden = !item;
    bootstrap.Modal.getOrCreateInstance(document.getElementById('apiKeyModal')).show();
}

function handleSaveApiKey() {
    const name = document.getElementById('api-key-name').value.trim();
    const key = document.getElementById('api-key-value').value.trim();
    const editing = apiKeyStore.items.find(it => it.id === _pendingApiKeyEditId);
    if (!name || (!editing && !key)) {
        showToast('Lỗi', 'Vui lòng nhập đầy đủ tên và API key.', 'warning');
        return;
    }
    const others = apiKeyStore.items.filter(it => it !== editing);
    if (others.some(it => it.name.toLowerCase() === name.toLowerCase())) {
        showToast('Lỗi', `Tên "${name}" đã tồn tại.`, 'warning');
        return;
    }
    const sameKey = key && others.find(it => it.key === key);
    if (sameKey) {
        showToast('Lỗi', `API key này đã được lưu với tên "${sameKey.name}".`, 'warning');
        return;
    }

    if (editing) {
        editing.name = name;
        if (key) editing.key = key;
    } else {
        apiKeyStore.items.push({ id: `k_${Date.now()}`, name, key });
    }
    saveApiKeyStore();
    renderApiKeySelect();
    bootstrap.Modal.getInstance(document.getElementById('apiKeyModal')).hide();
    showToast('Thành công', editing ? 'Đã cập nhật API key.' : 'Đã thêm API key.', 'success');
}

async function handleDeleteApiKey(id) {
    const item = apiKeyStore.items.find(it => it.id === id);
    if (!item) return;
    const confirmed = await showConfirmModal({
        title: 'Xóa API key',
        message: `Bạn có chắc muốn xóa API key "${item.name}"?`,
        confirmText: 'Xóa'
    });
    if (!confirmed) return;
    apiKeyStore.items = apiKeyStore.items.filter(it => it.id !== id);
    if (apiKeyStore.activeId === id) apiKeyStore.activeId = null;
    saveApiKeyStore();
    renderApiKeySelect();
}

function initApiKeySelect() {
    loadApiKeyStore();
    renderApiKeySelect();

    document.getElementById('api-key-menu').addEventListener('click', (event) => {
        const target = event.target.closest('[data-action]');
        if (!target) return;
        const { action, id } = target.dataset;
        if (action === 'select') {
            apiKeyStore.activeId = id;
            saveApiKeyStore();
            renderApiKeySelect();
        } else if (action === 'edit') {
            openApiKeyModal(id);
        } else if (action === 'delete') {
            handleDeleteApiKey(id);
        } else if (action === 'add') {
            openApiKeyModal(null);
        }
    });

    const modalEl = document.getElementById('apiKeyModal');
    document.getElementById('btn-save-api-key').addEventListener('click', handleSaveApiKey);
    modalEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleSaveApiKey();
        }
    });
    modalEl.addEventListener('shown.bs.modal', () => {
        document.getElementById('api-key-name').focus();
    });
    modalEl.addEventListener('hidden.bs.modal', () => {
        const input = document.getElementById('api-key-value');
        input.value = '';
        input.type = 'password';
        document.getElementById('btn-toggle-api-key').innerHTML = '<i class="bi bi-eye"></i>';
        _pendingApiKeyEditId = null;
    });
}

function setCsvFileNameDisplay(fileName) {
    const nameBox = document.getElementById('csv-file-name');
    if (!nameBox) return;
    const icon = nameBox.querySelector('i');
    if (icon) {
        icon.className = 'bi bi-file-earmark-text me-1 text-indigo';
    }
    nameBox.style.color = '';
    const textEl = document.getElementById('csv-file-name-text');
    if (textEl) {
        textEl.textContent = fileName;
    }
}

function isCsvFile(file) {
    if (!file) return false;
    const lowerName = String(file.name || '').toLowerCase();
    if (lowerName.endsWith('.csv')) return true;
    return file.type === 'text/csv' || file.type === 'application/vnd.ms-excel';
}

async function readJsonResponse(response) {
    const text = await response.text();
    if (!text) {
        throw new Error(`Server trả response rỗng (HTTP ${response.status})`);
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`Server không trả JSON hợp lệ (HTTP ${response.status})`);
    }
}

async function uploadCsvFile(file) {
    if (!file) return;
    if (!isCsvFile(file)) {
        showToast('Lỗi', 'Chỉ chấp nhận tệp CSV.', 'warning');
        return;
    }

    const formData = new FormData();
    formData.append('file', file);

    const btn = document.getElementById('btn-upload');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Đang xử lý CSV...';

    try {
        const response = await fetch('/api/upload', {
            method: 'POST',
            body: formData
        });
        
        const data = await readJsonResponse(response);
        if (!response.ok) throw new Error(data.error || 'Tải tệp thất bại');
        
        appState = data;
        warnIfCsvOutsideCurrentMonth(appState.dates || []);
        
        // Show validation errors if any
        if (data.validationErrors && data.validationErrors.length > 0) {
            const errorList = data.validationErrors.map(e => `<li>${escapeHtml(e)}</li>`).join('');
            showToast('Cảnh báo dữ liệu', 
                `<div style="max-height: 200px; overflow-y: auto;">
                    <p>Phát hiện một số vấn đề trong tệp CSV:</p>
                    <ul class="ps-3 mb-0">${errorList}</ul>
                </div>`, 
                'warning'
            );
        }

        renderApp();
        clearCheckDiffState();
        showToast('Thành công', 'Đã tải dữ liệu CSV thành công.', 'success');
    } catch (error) {
        showToast('Lỗi', error.message, 'danger');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="bi bi-upload me-1"></i>Chọn CSV';
        const fileInput = document.getElementById('csv-file');
        if (fileInput) {
            fileInput.value = '';
        }
    }
}

function initCsvDragAndDrop() {
    const body = document.body;
    const dropZone = document.getElementById('csv-drop-zone');

    if (!body) return;

    // Prevent default drag behaviors on the whole page
    const dragEvents = ['dragenter', 'dragover', 'dragleave', 'drop'];
    dragEvents.forEach((eventName) => {
        body.addEventListener(eventName, (event) => {
            event.preventDefault();
            event.stopPropagation();
        });
    });

    // Global drag indicator for body
    body.addEventListener('dragenter', (event) => {
        const hasFiles = event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');
        if (!hasFiles) return;
        _dragCounter += 1;
        body.classList.add('dragover-csv');
    });

    body.addEventListener('dragover', (event) => {
        const hasFiles = event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');
        if (!hasFiles) return;
        body.classList.add('dragover-csv');
    });

    body.addEventListener('dragleave', (event) => {
        const hasFiles = event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');
        if (!hasFiles) return;
        _dragCounter = Math.max(0, _dragCounter - 1);
        if (_dragCounter === 0) {
            body.classList.remove('dragover-csv');
        }
    });

    body.addEventListener('drop', async (event) => {
        body.classList.remove('dragover-csv');
        _dragCounter = 0;
        const files = event.dataTransfer ? event.dataTransfer.files : null;
        if (!files || files.length === 0) return;
        if (files.length > 1) {
            showToast('Lỗi', 'Chỉ hỗ trợ import 1 tệp CSV mỗi lần.', 'warning');
            return;
        }
        const file = files[0];
        if (!isCsvFile(file)) {
            showToast('Lỗi', 'Chỉ chấp nhận tệp CSV.', 'warning');
            return;
        }
        setCsvFileNameDisplay(file.name);
        await uploadCsvFile(file);
    });

    // Drop zone interactions
    if (dropZone) {
        const fileInput = document.getElementById('csv-file');

        dropZone.addEventListener('click', () => {
            if (fileInput) fileInput.click();
        });
        dropZone.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (fileInput) fileInput.click();
            }
        });

        dropZone.addEventListener('dragenter', (event) => {
            event.preventDefault();
            event.stopPropagation();
            dropZone.classList.add('csv-drop-zone-active');
        });

        dropZone.addEventListener('dragover', (event) => {
            event.preventDefault();
            event.stopPropagation();
            dropZone.classList.add('csv-drop-zone-active');
        });

        dropZone.addEventListener('dragleave', (event) => {
            event.preventDefault();
            event.stopPropagation();
            dropZone.classList.remove('csv-drop-zone-active');
        });

        dropZone.addEventListener('drop', async (event) => {
            event.preventDefault();
            event.stopPropagation();
            dropZone.classList.remove('csv-drop-zone-active');

            const files = event.dataTransfer ? event.dataTransfer.files : null;
            if (!files || files.length === 0) return;
            if (files.length > 1) {
                showToast('Lỗi', 'Chỉ hỗ trợ import 1 tệp CSV mỗi lần.', 'warning');
                return;
            }
            const file = files[0];
            if (!isCsvFile(file)) {
                showToast('Lỗi', 'Chỉ chấp nhận tệp CSV.', 'warning');
                return;
            }
            setCsvFileNameDisplay(file.name);
            await uploadCsvFile(file);
        });
    }
}

function updateTotals() {
    let totalHours = 0;
    const dayTotals = {};
    appState.dates.forEach(d => dayTotals[d] = 0);

    appState.tasks.forEach((task, index) => {
        let taskTotal = 0;
        appState.dates.forEach(date => {
            const h = parseFloat(task.dayEntries[date] || 0);
            taskTotal += h;
            dayTotals[date] += h;
        });
        task.totalHours = taskTotal;
        totalHours += taskTotal;
        
        const totalCell = document.getElementById(`total-${index}`);
        if (totalCell) {
            totalCell.innerText = taskTotal !== 0 ? taskTotal.toFixed(2) : '—';
        }
    });

    // Update Day Totals (bottom row)
    appState.dates.forEach(date => {
        const dayTotalCell = document.getElementById(`day-total-${date}`);
        if (dayTotalCell) {
            const v = dayTotals[date];
            dayTotalCell.textContent = v !== 0 ? v.toFixed(2) : '—';
        }
    });

    // Update grand total in bottom row
    const grandTotalCell = document.getElementById('day-total-all');
    if (grandTotalCell) {
        grandTotalCell.textContent = totalHours !== 0 ? totalHours.toFixed(2) : '—';
    }

    appState.effortSum = totalHours;
    document.getElementById('summary-hours').innerText = totalHours.toFixed(2);
}

function renderApp() {
    const hasTasks = appState.tasks.length > 0;
    const summaryBar = document.getElementById('summary-bar');
    summaryBar.style.display = hasTasks ? '' : 'none';
    summaryBar.classList.toggle('is-visible', hasTasks);
    updateSyncActionButtons();
    updateWorkflowSteps();

    if (hasTasks) {
        document.getElementById('summary-name').innerText = appState.memberName || 'Không có';
        document.getElementById('summary-role').innerText = appState.role || 'Không có';
        updateTotals();
    }

    updateSummaryMetrics();
    renderTable();
}

function renderTable() {
    const thead = document.getElementById('table-header');
    const tbody = document.getElementById('table-body');

    // Clear existing
    thead.innerHTML = '';
    tbody.innerHTML = '';

    // Render Headers
    let headerHtml = `<th class="sticky-col first-col">Issue ID</th>
                      <th class="sticky-col second-col">Tên</th>
                      <th class="sticky-col third-col text-center">Tổng giờ</th>`;

    // Only render date columns if there are tasks (to avoid wide table when empty)
    if (appState.tasks.length > 0) {
        const todayIso = new Date().toISOString().slice(0, 10);
        appState.dates.forEach(date => {
            const d = new Date(date + 'T00:00:00');
            const dayOfWeek = d.getDay();
            const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
            const isToday = date === todayIso;
            const dayNames = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
            const label = `${dayNames[dayOfWeek]}<br><span style="font-weight:400;font-size:0.7rem">${date.slice(5)}</span>`;
            headerHtml += `<th class="text-center min-w-100${isWeekend ? ' weekend-col' : ''}${isToday ? ' today-col' : ''}">${label}</th>`;
        });
    }
    headerHtml += `<th class="action-col text-center">Thao tác</th>`;
    thead.innerHTML = headerHtml;

    // Render Rows
    if (appState.tasks.length === 0) {
        const tr = document.createElement('tr');
        const colSpan = 4 + (appState.tasks.length > 0 ? appState.dates.length : 0);
        tr.innerHTML = `<td colspan="${colSpan}" class="empty-state-td">
            <div class="empty-state">
                <i class="bi bi-inbox empty-state-icon"></i>
                <h5 class="empty-state-title">Chưa có dữ liệu</h5>
                <p class="empty-state-desc">Vui lòng tải lên tệp CSV timesheet hoặc thêm công việc thủ công để bắt đầu log time.</p>
                <button class="btn btn-indigo" onclick="document.getElementById('csv-file').click()">
                    <i class="bi bi-upload me-2"></i>Tải tệp CSV ngay
                </button>
            </div>
        </td>`;
        tbody.appendChild(tr);
    } else {
        const dayTotals = {};
        appState.dates.forEach((d) => { dayTotals[d] = 0; });
        appState.tasks.forEach((task, taskIndex) => {
            const tr = document.createElement('tr');
            
            const hasIssueId = String(task.taskId || '').trim().length > 0;
            const issueCell = hasIssueId
                ? `<a href="${escapeAttr(task.taskUrl || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(String(task.taskId))}</a>`
                : `<span class="badge text-bg-warning">Thiếu ID</span>`;
            let rowHtml = `
                <td class="sticky-col first-col">${issueCell}</td>
                <td class="sticky-col second-col" title="${escapeAttr(task.taskName || '')}">${escapeHtml(task.taskName || '')}</td>
                <td class="sticky-col third-col text-center fw-bold" id="total-${taskIndex}">
                    ${task.totalHours !== 0 ? task.totalHours.toFixed(2) : '—'}
                </td>
            `;

            tr.innerHTML = rowHtml;

            // Add input cells for dates
            appState.dates.forEach(date => {
                const d = new Date(date + 'T00:00:00');
                const isWeekend = d.getDay() === 0 || d.getDay() === 6;
                const td = document.createElement('td');
                td.className = `text-center p-1${isWeekend ? ' weekend-col' : ''}`;
                const val = task.dayEntries[date] || 0;
                const hoursNum = parseFloat(val || 0) || 0;
                dayTotals[date] += hoursNum;
                
                const input = document.createElement('input');
                input.type = 'number';
                input.step = '0.5';
                input.placeholder = ' ';
                input.value = val !== 0 ? val : '';
                if (val < 0 || val > 24) {
                    input.classList.add('invalid-cell');
                }
                
                input.dataset.row = String(taskIndex);
                input.dataset.col = String(3 + appState.dates.indexOf(date));

                input.addEventListener('focus', () => {
                    setGridFocusStyle(input);
                });
                input.addEventListener('blur', () => {
                    window.setTimeout(() => {
                        if (!document.activeElement || document.activeElement.tagName !== 'INPUT') {
                            clearGridFocusStyle();
                        }
                    }, 0);
                });

                input.addEventListener('keydown', (e) => {
                    handleGridInputKeydown(e, input);
                });

                input.addEventListener('change', (e) => {
                    let newVal = parseFloat(e.target.value);
                    if (isNaN(newVal)) newVal = 0;
                    
                    if (newVal < 0 || newVal > 24) {
                        e.target.classList.add('invalid-cell');
                    } else {
                        e.target.classList.remove('invalid-cell');
                    }
                    
                    appState.tasks[taskIndex].dayEntries[date] = newVal;
                    updateTotals(); // Re-render to update totals without rebuilding the table
                    updateSummaryMetrics();
                    clearCheckDiffState();
                });

                td.appendChild(input);
                tr.appendChild(td);
            });

            // Action column
            const tdAction = document.createElement('td');
            tdAction.className = 'action-col text-center';

            const btnEdit = document.createElement('button');
            btnEdit.type = 'button';
            btnEdit.className = 'btn-icon btn-edit me-1';
            btnEdit.title = 'Chỉnh sửa';
            btnEdit.innerHTML = '<i class="bi bi-pencil"></i>';
            btnEdit.onclick = () => handleEditTask(taskIndex);

            const btnDel = document.createElement('button');
            btnDel.type = 'button';
            btnDel.className = 'btn-icon btn-delete';
            btnDel.title = 'Xóa';
            btnDel.innerHTML = '<i class="bi bi-trash3"></i>';
            btnDel.onclick = () => handleDeleteTask(taskIndex);

            tdAction.appendChild(btnEdit);
            tdAction.appendChild(btnDel);
            tr.appendChild(tdAction);

            tbody.appendChild(tr);
        });

        // Day totals row
        const totalTr = document.createElement('tr');
        totalTr.className = 'day-total-row';
        let totalRowHtml = `
            <td class="sticky-col first-col">Tổng ngày</td>
            <td class="sticky-col second-col"></td>
            <td class="sticky-col third-col text-center fw-bold" id="day-total-all">${appState.effortSum !== 0 ? appState.effortSum.toFixed(2) : '—'}</td>
        `;
        totalTr.innerHTML = totalRowHtml;
        appState.dates.forEach((date) => {
            const d = new Date(date + 'T00:00:00');
            const isWeekend = d.getDay() === 0 || d.getDay() === 6;
            const td = document.createElement('td');
            td.className = `text-center${isWeekend ? ' weekend-col' : ''}`;
            td.id = `day-total-${date}`;
            const v = dayTotals[date] || 0;
            td.textContent = v !== 0 ? v.toFixed(2) : '—';
            totalTr.appendChild(td);
        });
        const tdAction = document.createElement('td');
        tdAction.className = 'action-col text-center';
        tdAction.textContent = '—';
        totalTr.appendChild(tdAction);
        tbody.appendChild(totalTr);
    }
}

function collectSyncEntries() {
    const out = [];
    appState.tasks.forEach((task, taskIndex) => {
        if (!task.taskId) return;
        appState.dates.forEach(date => {
            const hours = parseFloat(task.dayEntries[date] || 0);
            if (hours > 0) {
                out.push({
                    entry_id: generateEntryId(),
                    issue_id: String(task.taskId),
                    spent_on: date,
                    hours,
                    activity_id: DEFAULT_ACTIVITY_ID,
                    taskName: task.taskName || '',
                    taskIndex
                });
            }
        });
    });
    return out;
}

function collectCheckData() {
    const dates = [...appState.dates].sort();
    const fromDate = dates[0] || '';
    const toDate = dates[dates.length - 1] || '';
    return { fromDate, toDate };
}

function getSyncEntriesForSubmit(collected) {
    if (!Array.isArray(collected) || collected.length === 0) return [];
    if (checkDiffRows.length === 0) return collected;
    const decisionMap = new Map();
    checkDiffRows.forEach((row) => {
        decisionMap.set(makeDiffKey(row.issue_id, row.spent_on), row.resolution);
    });
    return collected.filter((entry) => {
        const resolution = decisionMap.get(makeDiffKey(entry.issue_id, entry.spent_on));
        return resolution === 'update_web';
    });
}

function toApiEntries(rows) {
    return rows.map(e => ({
        entry_id: e.entry_id,
        issue_id: e.issue_id,
        spent_on: e.spent_on,
        hours: e.hours,
        activity_id: e.activity_id,
        redmine_hours: e.redmine_hours,
        delta: e.delta,
        redmine_entries: e.redmine_entries
    }));
}

function getCheckDiffEntriesForResolve(collected) {
    if (!Array.isArray(collected) || collected.length === 0) return [];
    const diffMap = new Map();
    checkDiffRows.forEach((row) => {
        if (row.status === 'pending' || row.error || row.resolution === 'same') return;
        if (row.delta == null || Number(row.delta || 0) <= 1e-9) return;
        diffMap.set(makeDiffKey(row.issue_id, row.spent_on), row);
    });
    return collected
        .filter((entry) => diffMap.has(makeDiffKey(entry.issue_id, entry.spent_on)))
        .map((entry) => {
            const diff = diffMap.get(makeDiffKey(entry.issue_id, entry.spent_on));
            return {
                ...entry,
                redmine_hours: diff ? diff.redmine_hours : undefined,
                delta: diff ? diff.delta : undefined,
                redmine_entries: diff ? diff.redmine_entries : undefined
            };
        });
}

function updateSyncActionButtons() {
    const btnCheckDiff = document.getElementById('btn-check-diff');
    const btnSync = document.getElementById('btn-sync');
    
    if (btnCheckDiff) {
        btnCheckDiff.disabled = _checkDiffInProgress || _checkDiffResolveInProgress;
    }

    if (btnSync) {
        btnSync.disabled = _checkDiffInProgress || _checkDiffResolveInProgress;
    }

    const btnResolveCheckDiff = document.getElementById('btn-check-diff-resolve');
    if (btnResolveCheckDiff) {
        const hasDiffToSync = checkDiffRows.some((row) => {
            if (row.status === 'pending' || row.error || row.resolution === 'same') return false;
            return row.delta != null && Number(row.delta || 0) > 1e-9;
        });
        btnResolveCheckDiff.disabled = _checkDiffInProgress || _checkDiffResolveInProgress || !hasDiffToSync;
        btnResolveCheckDiff.innerHTML = _checkDiffResolveInProgress
            ? '<span class="spinner-border spinner-border-sm me-1" style="width:0.65rem;height:0.65rem;"></span>Đang đồng bộ...'
            : '<i class="bi bi-cloud-arrow-up me-1"></i>Đồng bộ Redmine theo Web';
    }
    updateWorkflowSteps();
}

function escapeHtml(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
}

function escapeAttr(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;');
}

function setCheckDiffOverlayVisible(isVisible) {
    const overlay = document.getElementById('check-diff-overlay');
    if (!overlay) return;
    overlay.classList.toggle('show', isVisible);
    overlay.setAttribute('aria-hidden', isVisible ? 'false' : 'true');
}

function renderCheckDiffStatus(row, rowKey) {
    if (row.status === 'pending') {
        return '<span class="badge text-bg-secondary"><span class="spinner-border spinner-border-sm me-1" style="width:0.65rem;height:0.65rem;"></span>Đang check</span>';
    }
    if (row.error) {
        return `
            <div class="d-flex align-items-center gap-1">
                <button type="button" class="btn btn-sm btn-outline-danger check-diff-error-toggle" data-check-error-key="${escapeAttr(rowKey)}" title="${escapeAttr(row.error)}">Lỗi</button>
                <button type="button" class="btn btn-sm btn-outline-primary py-0 px-1" onclick="handleCheckDiff()" title="Thử lại">
                    <i class="bi bi-arrow-clockwise"></i>
                </button>
            </div>
        `;
    }
    if (row.sync_error) {
        const errorText = String(row.sync_error);
        const lines = errorText.split('\n').map(l => l.trim()).filter(l => l);
        const errorHtml = lines.map(l => `<div class="sync-error-item">${escapeHtml(l)}</div>`).join('');
        return `
            <div class="d-flex flex-column align-items-start gap-1">
                <span class="badge text-bg-danger">Đồng bộ lỗi</span>
                <div class="sync-error-list">${errorHtml}</div>
            </div>
        `;
    }
    if (row.resolution === 'same') {
        return '<span class="badge text-bg-success">Giống nhau</span>';
    }
    if (row.redmine_hours !== null && row.web_hours !== null && row.redmine_hours > row.web_hours) {
        return '<span class="badge bg-danger text-white">Cần điều chỉnh thủ công</span>';
    }
    if (row.resolution === 'update_web') {
        return '<span class="badge text-bg-primary">Update theo Web</span>';
    }
    if (row.resolution === 'accept_redmine') {
        return '<span class="badge text-bg-info">Chấp nhận Redmine</span>';
    }
    return '<span class="badge text-bg-warning">Khác nhau</span>';
}

function renderCheckDiffDelta(row) {
    const deltaVal = row.delta;
    if (deltaVal == null) return '—';
    const prefix = deltaVal > 0 ? '▲ +' : deltaVal < 0 ? '▼ ' : '';
    const cls = deltaVal > 0 ? 'check-diff-delta-positive' : deltaVal < 0 ? 'check-diff-delta-negative' : 'check-diff-delta-zero';
    return `<span class="${cls} fw-bold">${prefix}${Number(deltaVal).toFixed(2)}</span>`;
}

function renderRedmineEntriesPanel(row, rowKey) {
    if (row.status !== 'done' || row.error) return '';
    if (_collapsedCheckDiffEntries.has(rowKey)) return '';
    const entries = Array.isArray(row.redmine_entries) ? row.redmine_entries : [];
    const totalHours = row.redmine_hours == null ? '0.00' : Number(row.redmine_hours).toFixed(2);
    const rowsHtml = entries.length > 0
        ? entries.map((entry, idx) => {
            const entryId = entry.id == null ? `Entry ${idx + 1}` : `#${escapeHtml(String(entry.id))}`;
            const hours = Number(entry.hours || 0).toFixed(2);
            const comments = entry.comments ? escapeHtml(String(entry.comments)) : '—';
            const createdOn = entry.created_on ? escapeHtml(String(entry.created_on)) : '—';
            const canMutate = entry.id != null;
            const entryKey = String(entry.id);
            const pendingAction = _mutatingCheckDiffEntryActions.get(entryKey);
            const isMutating = Boolean(pendingAction);
            const disabledAttr = isMutating ? ' disabled aria-busy="true"' : '';
            const editIcon = pendingAction === 'edit'
                ? '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span>'
                : '<i class="bi bi-pencil"></i>';
            const deleteIcon = pendingAction === 'delete'
                ? '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span>'
                : '<i class="bi bi-trash3"></i>';
            const actionHtml = canMutate
                ? `
                    <span class="check-diff-entry-actions">
                        <button type="button" class="btn btn-sm btn-outline-primary check-diff-entry-action" title="${pendingAction === 'edit' ? 'Đang sửa...' : 'Sửa giờ'}" data-entry-action="edit" data-entry-id="${escapeAttr(entryKey)}" data-issue="${escapeAttr(String(row.issue_id))}" data-date="${escapeAttr(String(row.spent_on))}" data-web-hours="${escapeAttr(String(row.web_hours || 0))}" data-current-hours="${escapeAttr(String(entry.hours || 0))}"${disabledAttr}>${editIcon}</button>
                        <button type="button" class="btn btn-sm btn-outline-danger check-diff-entry-action" title="${pendingAction === 'delete' ? 'Đang xóa...' : 'Xóa entry'}" data-entry-action="delete" data-entry-id="${escapeAttr(entryKey)}" data-issue="${escapeAttr(String(row.issue_id))}" data-date="${escapeAttr(String(row.spent_on))}" data-web-hours="${escapeAttr(String(row.web_hours || 0))}"${disabledAttr}>${deleteIcon}</button>
                    </span>
                `
                : '<span class="text-muted">—</span>';
            return `
                <div class="check-diff-entry-row">
                    <span class="check-diff-entry-id">${entryId}</span>
                    <span class="check-diff-entry-hours">${hours}h</span>
                    <span class="check-diff-entry-comment">${comments}</span>
                    <span class="check-diff-entry-meta">${createdOn}</span>
                    ${actionHtml}
                </div>
            `;
        }).join('')
        : '<div class="check-diff-entry-empty">Không có entry Redmine cho dòng này.</div>';

    return `
        <tr class="check-diff-entry-detail-row">
            <td colspan="6">
                <div class="check-diff-detail-panel">
                    <div class="check-diff-detail-head">
                        <span>Redmine time entries</span>
                        <span>${entries.length} entry · ${totalHours}h</span>
                    </div>
                    <div class="check-diff-entry-table">
                        <div class="check-diff-entry-row check-diff-entry-row-head">
                            <span>Time Entry ID</span>
                            <span>Hours</span>
                            <span>Comment</span>
                            <span>Created</span>
                            <span></span>
                        </div>
                        ${rowsHtml}
                    </div>
                </div>
            </td>
        </tr>
    `;
}

function upsertCheckDiffRowFromCheck(check) {
    if (!check) return;
    const key = makeDiffKey(check.issue_id, check.spent_on);
    const idx = checkDiffRows.findIndex((row) => makeDiffKey(row.issue_id, row.spent_on) === key);
    const nextRow = {
        ...check,
        status: check.error ? 'error' : 'done',
        original_web_hours: check.web_hours,
        web_task_snapshots: getTaskSnapshotsForIssueDate(check.issue_id, check.spent_on),
        resolution: check.is_same ? 'same' : 'unresolved',
        sync_error: null,
        sync_action: null
    };
    if (idx >= 0) {
        checkDiffRows[idx] = { ...checkDiffRows[idx], ...nextRow };
    } else {
        checkDiffRows.push(nextRow);
    }
}

function applyResolveCheckPayload(payload) {
    if (payload.check) {
        upsertCheckDiffRowFromCheck(payload.check);
    }
    const key = makeDiffKey(payload.issue_id, payload.spent_on);
    const row = checkDiffRows.find((r) => makeDiffKey(r.issue_id, r.spent_on) === key);
    if (row) {
        row.sync_error = payload.ok ? null : payload.error;
        row.sync_action = payload.action;
    }
}

function renderCheckDiffErrorPanel(row, rowKey) {
    if (!row.error || !_expandedCheckDiffErrors.has(rowKey)) return '';
    const errorText = String(row.error);
    const lines = errorText.split('\n').map(l => l.trim()).filter(l => l);
    const errorHtml = lines.map(l => `<div class="mb-1">${escapeHtml(l)}</div>`).join('');
    return `
        <tr class="check-diff-error-detail-row">
            <td colspan="6">
                <div class="check-diff-error-detail">
                    <div class="check-diff-error-title">Chi tiết lỗi</div>
                    <div class="text-danger fw-bold">${errorHtml}</div>
                </div>
            </td>
        </tr>
    `;
}

function renderCheckDiffRows() {
    const tbody = document.getElementById('check-diff-body');
    const countEl = document.getElementById('check-diff-count');
    if (!tbody || !countEl) return;
    const doneCount = checkDiffRows.filter((row) => row.status !== 'pending').length;
    countEl.textContent = _checkDiffInProgress ? `${doneCount}/${checkDiffRows.length}` : String(checkDiffRows.length);
    renderCheckDiffSummary();
    if (checkDiffRows.length === 0) {
        tbody.innerHTML = '<tr id="check-diff-empty-row"><td colspan="6" class="text-center text-muted py-4">Chưa có dữ liệu check.</td></tr>';
        return;
    }
    tbody.innerHTML = '';
    checkDiffRows.forEach((row) => {
        const tr = document.createElement('tr');
        const rowKey = makeDiffKey(row.issue_id, row.spent_on);
        tr.className = 'check-diff-main-row';
        tr.setAttribute('data-check-row-key', rowKey);
        if (row.error) {
            tr.className += ' check-diff-error-row';
            tr.setAttribute('data-check-error-key', rowKey);
        }
        if (row.redmine_hours !== null && row.web_hours !== null && row.redmine_hours > row.web_hours) {
            tr.classList.add('check-diff-redmine-greater-row');
        } else if (row.redmine_hours !== null && row.web_hours !== null && row.web_hours > row.redmine_hours) {
            tr.classList.add('check-diff-web-greater-row');
        }
        const expandIcon = row.status === 'done' && !row.error
            ? `<i class="bi ${_collapsedCheckDiffEntries.has(rowKey) ? 'bi-chevron-right' : 'bi-chevron-down'} check-diff-expand-icon"></i>`
            : '';

        tr.innerHTML = `
            <td class="text-nowrap">${expandIcon}${escapeHtml(String(row.issue_id))}</td>
            <td class="text-nowrap">${escapeHtml(row.spent_on)}</td>
            <td class="text-end">${Number(row.web_hours || 0).toFixed(2)}</td>
            <td class="text-end">${row.redmine_hours == null ? '—' : Number(row.redmine_hours).toFixed(2)}</td>
            <td class="text-end">${renderCheckDiffDelta(row)}</td>
            <td>${renderCheckDiffStatus(row, rowKey)}</td>
        `;
        tbody.appendChild(tr);
        tbody.insertAdjacentHTML('beforeend', renderRedmineEntriesPanel(row, rowKey));
        tbody.insertAdjacentHTML('beforeend', renderCheckDiffErrorPanel(row, rowKey));
    });
}

function applyResolutionForDiff(issueId, spentOn, action) {
    const key = makeDiffKey(issueId, spentOn);
    const row = checkDiffRows.find((x) => makeDiffKey(x.issue_id, x.spent_on) === key);
    if (!row) return;
    if (action === 'update_web') {
        if (Array.isArray(row.web_task_snapshots) && row.web_task_snapshots.length > 0) {
            row.web_task_snapshots.forEach((snapshot) => {
                if (!appState.tasks[snapshot.taskIndex]) return;
                appState.tasks[snapshot.taskIndex].dayEntries[spentOn] = snapshot.hours;
            });
            renderApp();
        }
        row.resolution = 'update_web';
    } else if (action === 'accept_redmine') {
        const matching = [];
        appState.tasks.forEach((task, taskIndex) => {
            if (String(task.taskId || '').trim() !== String(issueId)) return;
            const h = parseFloat(task.dayEntries[spentOn] || 0) || 0;
            if (h > 0) {
                matching.push({ taskIndex });
            }
        });
        if (matching.length === 0) return;
        const targetHours = parseFloat(row.redmine_hours || 0) || 0;
        matching.forEach((m, idx) => {
            appState.tasks[m.taskIndex].dayEntries[spentOn] = idx === 0 ? targetHours : 0;
        });
        row.resolution = 'accept_redmine';
        renderApp();
    }
    renderCheckDiffRows();
    renderInlineDiffIndicators();
    hideDiffPopover();
    updateSyncActionButtons();
}

async function runCheckDiff(entries, apiKey) {
    const response = await fetch('/api/sync/check', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ host: _activeHost, apiKey, entries: toApiEntries(entries) })
    });
    const data = await readJsonResponse(response);
    if (!response.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
    }
    return data.items || [];
}

async function runCheckDiffStream(entries, apiKey) {
    const response = await fetch('/api/sync/check/stream', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'text/event-stream'
        },
        body: JSON.stringify({ host: _activeHost, apiKey, entries: toApiEntries(entries) })
    });

    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';
        for (const block of blocks) {
            for (const line of block.split('\n')) {
                if (!line.startsWith('data: ')) continue;
                const payload = JSON.parse(line.slice(6));
                if (payload.type === 'result') {
                    const key = makeDiffKey(payload.issue_id, payload.spent_on);
                    const idx = checkDiffRows.findIndex((row) => makeDiffKey(row.issue_id, row.spent_on) === key);
                    const nextRow = {
                        ...payload,
                        status: payload.error ? 'error' : 'done',
                        original_web_hours: payload.web_hours,
                        web_task_snapshots: getTaskSnapshotsForIssueDate(payload.issue_id, payload.spent_on),
                        resolution: payload.is_same ? 'same' : 'unresolved'
                    };
                    delete nextRow.type;
                    if (idx >= 0) {
                        checkDiffRows[idx] = { ...checkDiffRows[idx], ...nextRow };
                    } else {
                        _collapsedCheckDiffEntries.add(key);
                        checkDiffRows.push(nextRow);
                    }
                    renderCheckDiffRows();
                    renderInlineDiffIndicators();
                    updateSyncActionButtons();
                } else if (payload.type === 'done') {
                    if ((payload.failed || 0) === 0) {
                        showToast('Hoàn tất', `Đã check ${payload.total} dòng.`, 'success');
                    } else {
                        showToast('Hoàn tất (có lỗi)', `Thành công: ${payload.success}, lỗi: ${payload.failed}.`, 'warning');
                    }
                }
            }
        }
    }
}

async function runCheckDiffRange(checkData, apiKey) {
    const { fromDate, toDate } = checkData;
    if (!fromDate || !toDate) {
        throw new Error('Không có ngày để kiểm tra');
    }

    const response = await fetch('/api/sync/check/user-range', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: _activeHost, apiKey, from_date: fromDate, to_date: toDate })
    });

    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${response.status}`);
    }

    const data = await response.json();
    const redmineIssues = data.issues || {};

    const webHoursMap = new Map();
    appState.tasks.forEach(task => {
        if (!task.taskId) return;
        const issueId = String(task.taskId);
        appState.dates.forEach(date => {
            const hours = parseFloat(task.dayEntries[date] || 0);
            if (hours > 0) {
                const key = makeDiffKey(issueId, date);
                webHoursMap.set(key, (webHoursMap.get(key) || 0) + hours);
            }
        });
    });

    const results = [];
    for (const [key, webHours] of webHoursMap) {
        const [issueId, spentOn] = key.split('__');
        const redmineEntries = redmineIssues[issueId] || [];
        const redmineEntriesForDate = redmineEntries.filter(e => e.spent_on === spentOn);
        const redmineHours = redmineEntriesForDate.reduce((sum, e) => sum + (parseFloat(e.hours) || 0), 0);
        const delta = Math.round((webHours - redmineHours) * 10000) / 10000;
        const isSame = Math.abs(delta) < 1e-9;

        results.push({
            issue_id: issueId,
            spent_on: spentOn,
            web_hours: Math.round(webHours * 10000) / 10000,
            redmine_hours: Math.round(redmineHours * 10000) / 10000,
            delta,
            is_same: isSame,
            count_redmine_entries: redmineEntriesForDate.length,
            redmine_entries: redmineEntriesForDate,
            status: 'done',
            original_web_hours: webHours,
            web_task_snapshots: getTaskSnapshotsForIssueDate(issueId, spentOn),
            resolution: isSame ? 'same' : 'unresolved'
        });
    }

    for (const [issueId, redmineEntries] of Object.entries(redmineIssues)) {
        const groupedByDate = new Map();
        redmineEntries.forEach(e => {
            const key = makeDiffKey(issueId, e.spent_on);
            if (!groupedByDate.has(key)) {
                groupedByDate.set(key, []);
            }
            groupedByDate.get(key).push(e);
        });

        groupedByDate.forEach((entries, key) => {
            if (webHoursMap.has(key)) return;
            const [id, spentOn] = key.split('__');
            const redmineHours = entries.reduce((sum, e) => sum + (parseFloat(e.hours) || 0), 0);
            if (redmineHours > 0) {
                results.push({
                    issue_id: id,
                    spent_on: spentOn,
                    web_hours: 0,
                    redmine_hours: Math.round(redmineHours * 10000) / 10000,
                    delta: Math.round((0 - redmineHours) * 10000) / 10000,
                    is_same: false,
                    count_redmine_entries: entries.length,
                    redmine_entries: entries,
                    status: 'done',
                    original_web_hours: 0,
                    web_task_snapshots: getTaskSnapshotsForIssueDate(id, spentOn),
                    resolution: 'unresolved'
                });
            }
        });
    }

    return results;
}
    
async function runResolveCheckDiffStream(entries, apiKey) {
    const response = await fetch('/api/sync/check/resolve/stream', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'text/event-stream'
        },
        body: JSON.stringify({ host: _activeHost, apiKey, entries: toApiEntries(entries) })
    });

    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';
        for (const block of blocks) {
            for (const line of block.split('\n')) {
                if (!line.startsWith('data: ')) continue;
                const payload = JSON.parse(line.slice(6));
                if (payload.type === 'result') {
                    applyResolveCheckPayload(payload);
                    renderCheckDiffRows();
                    renderInlineDiffIndicators();
                    updateSyncActionButtons();
                    if (!payload.ok && payload.action === 'blocked_redmine_greater') {
                        showToast('Không đồng bộ được', `${payload.issue_id} ngày ${payload.spent_on}: Redmine lớn hơn Web.`, 'warning');
                    }
                } else if (payload.type === 'done') {
                    if ((payload.failed || 0) === 0) {
                        showToast('Hoàn tất', `Đã đồng bộ ${payload.success} dòng, bỏ qua ${payload.skipped} dòng đã giống nhau.`, 'success');
                    } else {
                        showToast('Hoàn tất (có dòng chưa đồng bộ)', `Thành công: ${payload.success}, bỏ qua: ${payload.skipped}, không đồng bộ: ${payload.failed}.`, 'warning');
                    }
                }
            }
        }
    }
}

async function mutateRedmineTimeEntry({ entryId, issueId, spentOn, webHours, hours, method, apiKey }) {
    const body = {
        host: _activeHost,
        apiKey,
        issueId,
        spentOn,
        webHours,
        activityId: DEFAULT_ACTIVITY_ID
    };
    if (method === 'PATCH') {
        body.hours = hours;
    }
    const response = await fetch(`/api/sync/check/time-entry/${encodeURIComponent(entryId)}`, {
        method,
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
    });
    const data = await readJsonResponse(response);
    if (!response.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
    }
    return data.check;
}

// Raise Bootstrap's backdrop above .sync-overlay / .diff-popover / .undo-delete-banner
document.addEventListener('show.bs.modal', (e) => {
    if (e.defaultPrevented || !e.target.classList?.contains('modal-above-overlay')) return;
    const prevCount = document.querySelectorAll('.modal-backdrop').length;
    queueMicrotask(() => {
        const backdrops = document.querySelectorAll('.modal-backdrop');
        if (backdrops.length > prevCount) {
            backdrops[backdrops.length - 1].classList.add('modal-backdrop-above-overlay');
        }
    });
});

/** Wait for any ongoing hide transition before re-showing a Bootstrap modal. */
function runWhenModalReady(modalEl, openFn) {
    const isHiding = !modalEl.classList.contains('show') && getComputedStyle(modalEl).display !== 'none';
    if (isHiding) {
        modalEl.addEventListener('hidden.bs.modal', openFn, { once: true });
    } else {
        openFn();
    }
}

/** Show an in-page confirmation modal instead of window.confirm (which browsers can suppress). */
function showConfirmModal({ title = 'Xác nhận', message = '', confirmText = 'Xác nhận' }) {
    return new Promise((resolve) => {
        const modalEl = document.getElementById('confirmActionModal');
        const titleEl = document.getElementById('confirm-action-title');
        const msgEl = document.getElementById('confirm-action-message');
        const okBtn = document.getElementById('btn-confirm-action-ok');
        if (!modalEl || !titleEl || !msgEl || !okBtn) {
            resolve(false);
            return;
        }

        runWhenModalReady(modalEl, () => {
            titleEl.textContent = title;
            msgEl.textContent = message;
            okBtn.textContent = confirmText;

            let settled = false;
            const finish = (result) => {
                if (settled) return;
                settled = true;
                okBtn.removeEventListener('click', onConfirm);
                modalEl.removeEventListener('keydown', onKeydown);
                modalEl.removeEventListener('hidden.bs.modal', onHidden);
                resolve(result);
            };
            const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
            const onConfirm = () => {
                finish(true);
                modal.hide();
            };
            const onKeydown = (e) => {
                if (e.key === 'Enter' && !e.target.closest('[data-bs-dismiss="modal"]')) {
                    e.preventDefault();
                    onConfirm();
                }
            };
            const onHidden = () => finish(false);

            okBtn.addEventListener('click', onConfirm);
            modalEl.addEventListener('keydown', onKeydown);
            modalEl.addEventListener('hidden.bs.modal', onHidden);
            modal.show();
        });
    });
}

/** Prompt for updated Redmine entry hours via Bootstrap modal instead of window.prompt. */
function promptEntryHoursModal({ entryId, issueId, spentOn, currentHours }) {
    return new Promise((resolve) => {
        const modalEl = document.getElementById('editEntryHoursModal');
        const metaEl = document.getElementById('edit-entry-hours-meta');
        const inputEl = document.getElementById('edit-entry-hours-input');
        const errorEl = document.getElementById('edit-entry-hours-error');
        const saveBtn = document.getElementById('btn-confirm-edit-entry-hours');
        if (!modalEl || !metaEl || !inputEl || !saveBtn) {
            resolve(null);
            return;
        }

        runWhenModalReady(modalEl, () => {
            metaEl.textContent = `Time entry #${entryId} · Issue #${issueId} · ${spentOn}`;
            inputEl.value = String(currentHours);
            inputEl.classList.remove('is-invalid');
            if (errorEl) errorEl.textContent = '';

            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                saveBtn.removeEventListener('click', onSave);
                inputEl.removeEventListener('input', onInput);
                modalEl.removeEventListener('keydown', onKeydown);
                modalEl.removeEventListener('shown.bs.modal', onShown);
                modalEl.removeEventListener('hidden.bs.modal', onHidden);
                resolve(value);
            };
            const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
            const onInput = () => {
                inputEl.classList.remove('is-invalid');
                if (errorEl) errorEl.textContent = '';
            };
            const onSave = () => {
                const raw = inputEl.value.trim();
                const parsed = parseFloat(raw);
                if (raw === '' || !Number.isFinite(parsed) || parsed < 0) {
                    inputEl.classList.add('is-invalid');
                    if (errorEl) errorEl.textContent = 'Vui lòng nhập số giờ hợp lệ (≥ 0).';
                    inputEl.focus();
                    inputEl.select();
                    return;
                }
                finish(raw);
                modal.hide();
            };
            const onKeydown = (e) => {
                if (e.key === 'Enter' && !e.target.closest('[data-bs-dismiss="modal"]')) {
                    e.preventDefault();
                    onSave();
                }
            };
            const onShown = () => {
                inputEl.focus();
                inputEl.select();
            };
            const onHidden = () => finish(null);

            saveBtn.addEventListener('click', onSave);
            inputEl.addEventListener('input', onInput);
            modalEl.addEventListener('keydown', onKeydown);
            modalEl.addEventListener('shown.bs.modal', onShown);
            modalEl.addEventListener('hidden.bs.modal', onHidden);
            modal.show();
        });
    });
}

async function handleCheckDiffEntryAction(btn) {
    const apiKey = getActiveApiKey();
    if (!apiKey) {
        showToast('Lỗi', 'Vui lòng chọn API key', 'warning');
        return;
    }
    const action = btn.getAttribute('data-entry-action');
    const entryId = btn.getAttribute('data-entry-id');
    const issueId = btn.getAttribute('data-issue');
    const spentOn = btn.getAttribute('data-date');
    const webHours = parseFloat(btn.getAttribute('data-web-hours') || '0') || 0;
    if (!action || !entryId || !issueId || !spentOn) return;
    if (_mutatingCheckDiffEntryActions.has(entryId)) return;

    let method = 'DELETE';
    let hours = null;
    if (action === 'edit') {
        const currentHours = parseFloat(btn.getAttribute('data-current-hours') || '0') || 0;
        const raw = await promptEntryHoursModal({ entryId, issueId, spentOn, currentHours });
        if (raw == null) return;
        hours = parseFloat(raw);
        if (!Number.isFinite(hours) || hours < 0) {
            showToast('Lỗi', 'Giờ chỉnh sửa không hợp lệ.', 'warning');
            return;
        }
        method = 'PATCH';
    } else if (action === 'delete') {
        const confirmed = await showConfirmModal({
            title: 'Xóa time entry',
            message: `Bạn có chắc muốn xóa time entry #${entryId} (Issue #${issueId} — ${spentOn})?`,
            confirmText: 'Xóa'
        });
        if (!confirmed) return;
    } else {
        return;
    }

    _mutatingCheckDiffEntryActions.set(entryId, action);
    renderCheckDiffRows();
    try {
        const check = await mutateRedmineTimeEntry({
            entryId,
            issueId,
            spentOn,
            webHours,
            hours,
            method,
            apiKey
        });
        upsertCheckDiffRowFromCheck(check);
        renderInlineDiffIndicators();
        updateSyncActionButtons();
        showToast('Thành công', action === 'edit' ? 'Đã sửa time entry.' : 'Đã xóa time entry.', 'success');
    } catch (error) {
        showToast('Lỗi', error.message, 'danger');
    } finally {
        _mutatingCheckDiffEntryActions.delete(entryId);
        renderCheckDiffRows();
    }
}

function hasInvalidHours() {
    return appState.tasks.some(task => 
        Object.values(task.dayEntries).some(h => {
            const val = parseFloat(h);
            return val < 0 || val > 24;
        })
    );
}

async function handleCheckDiff() {
    if (_checkDiffInProgress || _checkDiffResolveInProgress) return;
    if (hasInvalidHours()) {
        showAlert('Lỗi dữ liệu: Vui lòng sửa các ô có giờ làm việc âm hoặc vượt quá 24h trước khi tiếp tục.');
        return;
    }
    const apiKey = getActiveApiKey();
    if (!apiKey) {
        showToast('Lỗi', 'Vui lòng chọn API key', 'warning');
        return;
    }
    const checkData = collectCheckData();
    if (!checkData.fromDate || !checkData.toDate) {
        showToast('Thông báo', 'Không có ngày để kiểm tra.', 'info');
        return;
    }
    const collected = collectSyncEntries();
    _expandedCheckDiffErrors = new Set();
    checkDiffRows = buildPendingCheckDiffRows(collected);
    _collapsedCheckDiffEntries = new Set(
        checkDiffRows.map((row) => makeDiffKey(row.issue_id, row.spent_on))
    );
    _checkDiffInProgress = true;
    renderCheckDiffRows();
    renderInlineDiffIndicators();
    setCheckDiffOverlayVisible(true);
    updateSyncActionButtons();

    try {
        const results = await runCheckDiffRange(checkData, apiKey);
        checkDiffRows = results;
        checkDiffRows.forEach(row => {
            const key = makeDiffKey(row.issue_id, row.spent_on);
            if (row.redmine_hours !== null && row.web_hours !== null && row.redmine_hours > row.web_hours) {
                _collapsedCheckDiffEntries.delete(key);
            } else {
                _collapsedCheckDiffEntries.add(key);
            }
        });
        showToast('Hoàn tất', `Đã kiểm tra xong ${results.length} dòng.`, 'success');
    } catch (error) {
        showToast('Lỗi', error.message, 'danger');
        checkDiffRows.forEach(row => {
            row.status = 'error';
            row.error = error.message;
        });
    } finally {
        _checkDiffInProgress = false;
        renderCheckDiffRows();
        renderInlineDiffIndicators();
        updateSyncActionButtons();
    }
}

async function handleSync(e) {
    if (e) e.preventDefault();
    if (_checkDiffInProgress || _checkDiffResolveInProgress) return;
    if (hasInvalidHours()) {
        showAlert('Lỗi dữ liệu: Vui lòng sửa các ô có giờ làm việc âm hoặc vượt quá 24h trước khi tiếp tục.');
        return;
    }
    const apiKey = getActiveApiKey();
    if (!apiKey) {
        showToast('Lỗi', 'Vui lòng chọn API key', 'warning');
        return;
    }
    const checkData = collectCheckData();
    if (!checkData.fromDate || !checkData.toDate) {
        showToast('Thông báo', 'Không có ngày để đồng bộ.', 'info');
        return;
    }
    const collected = collectSyncEntries();
    _expandedCheckDiffErrors = new Set();
    checkDiffRows = buildPendingCheckDiffRows(collected);
    _collapsedCheckDiffEntries = new Set(
        checkDiffRows.map((row) => makeDiffKey(row.issue_id, row.spent_on))
    );
    _checkDiffInProgress = true;
    renderCheckDiffRows();
    renderInlineDiffIndicators();
    setCheckDiffOverlayVisible(true);
    updateSyncActionButtons();

    try {
        // Bước 1: Check
        const results = await runCheckDiffRange(checkData, apiKey);
        checkDiffRows = results;
        checkDiffRows.forEach(row => {
            const key = makeDiffKey(row.issue_id, row.spent_on);
            if (row.redmine_hours !== null && row.web_hours !== null && row.redmine_hours > row.web_hours) {
                _collapsedCheckDiffEntries.delete(key);
            } else {
                _collapsedCheckDiffEntries.add(key);
            }
        });
        
        // Bước 2: Tự động đồng bộ các dòng có chênh lệch (Web > Redmine)
        const filtered = getCheckDiffEntriesForResolve(collected);
        if (filtered.length > 0) {
            _checkDiffResolveInProgress = true;
            _checkDiffInProgress = false; // Chuyển trạng thái từ check sang resolve
            updateSyncActionButtons();
            await runResolveCheckDiffStream(filtered, apiKey);
        } else {
            showToast('Hoàn tất', `Dữ liệu đã khớp, không cần đồng bộ.`, 'success');
        }
    } catch (error) {
        showToast('Lỗi', error.message, 'danger');
        checkDiffRows.forEach(row => {
            row.status = 'error';
            row.error = error.message;
        });
    } finally {
        _checkDiffInProgress = false;
        _checkDiffResolveInProgress = false;
        renderCheckDiffRows();
        renderInlineDiffIndicators();
        updateSyncActionButtons();
    }
}

async function handleResolveCheckDiff() {
    if (hasInvalidHours()) {
        showAlert('Lỗi dữ liệu: Vui lòng sửa các ô có giờ làm việc âm hoặc vượt quá 24h trước khi tiếp tục.');
        return;
    }
    const apiKey = getActiveApiKey();
    if (!apiKey) {
        showToast('Lỗi', 'Vui lòng chọn API key', 'warning');
        return;
    }
    const collected = collectSyncEntries();
    const filtered = getCheckDiffEntriesForResolve(collected);
    if (filtered.length === 0) {
        showToast('Thông báo', 'Không có dữ liệu giờ làm việc để đồng bộ.', 'info');
        return;
    }
    _checkDiffResolveInProgress = true;
    updateSyncActionButtons();
    try {
        await runResolveCheckDiffStream(filtered, apiKey);
    } catch (error) {
        showToast('Lỗi', error.message, 'danger');
    } finally {
        _checkDiffResolveInProgress = false;
        updateSyncActionButtons();
    }
}

function handleDeleteTask(taskIndex) {
    const task = appState.tasks[taskIndex];
    if (!task) return;
    _lastDeletedTask = {
        task: { ...task, dayEntries: { ...task.dayEntries } },
        index: taskIndex
    };
    appState.tasks.splice(taskIndex, 1);
    renderApp();
    clearCheckDiffState();
    showUndoDeleteBanner(task);
}

function showUndoDeleteBanner(task) {
    const banner = document.getElementById('undo-delete-banner');
    const text = document.getElementById('undo-delete-text');
    if (!banner || !text || !_lastDeletedTask) return;
    const taskName = task.taskName || task.taskId || 'công việc';
    text.innerText = `Đã xóa "${taskName}".`;
    banner.hidden = false;
    if (_undoDeleteTimer) {
        window.clearTimeout(_undoDeleteTimer);
    }
    _undoDeleteTimer = window.setTimeout(() => {
        hideUndoDeleteBanner();
        _lastDeletedTask = null;
    }, 8000);
}

function hideUndoDeleteBanner() {
    const banner = document.getElementById('undo-delete-banner');
    if (!banner) return;
    banner.hidden = true;
}

function handleUndoDeleteTask() {
    if (!_lastDeletedTask) return;
    const safeIndex = Math.min(_lastDeletedTask.index, appState.tasks.length);
    appState.tasks.splice(safeIndex, 0, _lastDeletedTask.task);
    if (_undoDeleteTimer) {
        window.clearTimeout(_undoDeleteTimer);
        _undoDeleteTimer = null;
    }
    hideUndoDeleteBanner();
    _lastDeletedTask = null;
    renderApp();
    clearCheckDiffState();
}

function setGridFocusStyle(inputEl) {
    clearGridFocusStyle();
    const td = inputEl.closest('td');
    if (!td) return;
    const tr = td.closest('tr');
    if (tr) tr.classList.add('row-focus');
    const table = td.closest('table');
    if (!table) return;
    const colIdx = td.cellIndex;
    const rows = table.rows;
    for (let i = 0; i < rows.length; i++) {
        if (rows[i].cells[colIdx]) rows[i].cells[colIdx].classList.add('col-focus');
    }
}

function clearGridFocusStyle() {
    document.querySelectorAll('#matrix-table tr.row-focus').forEach((row) => row.classList.remove('row-focus'));
    document.querySelectorAll('#matrix-table .col-focus').forEach((cell) => cell.classList.remove('col-focus'));
}

function handleGridInputKeydown(event, inputEl) {
    const row = Number(inputEl.dataset.row);
    const col = Number(inputEl.dataset.col);
    const rowDelta = event.key === 'Enter' ? (event.shiftKey ? -1 : 1) : 0;
    const colDelta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (event.key === 'Tab') {
        event.preventDefault();
        const minCol = 3;
        const maxCol = 3 + Math.max(0, appState.dates.length - 1);
        const dir = event.shiftKey ? -1 : 1;
        let nextRow = row;
        let nextCol = col + dir;
        if (nextCol > maxCol) {
            nextRow = row + 1;
            nextCol = minCol;
        } else if (nextCol < minCol) {
            nextRow = row - 1;
            nextCol = maxCol;
        }
        focusGridInputByPosition(nextRow, nextCol);
        return;
    }
    if (rowDelta === 0 && colDelta === 0) return;
    event.preventDefault();
    focusGridInputByPosition(row + rowDelta, col + colDelta);
}

function focusGridInputByPosition(row, col) {
    const selector = `#matrix-table input[data-row="${row}"][data-col="${col}"]`;
    const nextInput = document.querySelector(selector);
    if (!nextInput) return;
    nextInput.focus();
    nextInput.select();
}

function updateCurrentMonthLabel() {
    const el = document.getElementById('current-month-label');
    if (!el) return;
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    el.textContent = `${mm}/${now.getFullYear()}`;
}

function warnIfCsvOutsideCurrentMonth(dates) {
    if (!Array.isArray(dates) || dates.length === 0) return;
    const now = new Date();
    const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const hasOther = dates.some((d) => String(d || '').slice(0, 7) !== currentYm);
    if (hasOther) {
        showToast('Lưu ý', 'CSV có ngày không thuộc tháng hiện tại. Vui lòng kiểm tra lại trước khi đồng bộ.', 'warning');
    }
}

function updateWorkflowSteps() {
    const s1 = document.getElementById('step-1');
    const s2 = document.getElementById('step-2');
    const s3 = document.getElementById('step-3');
    if (!s1 || !s2 || !s3) return;
    const hasTasks = appState.tasks.length > 0;
    s1.classList.toggle('is-active', !hasTasks);
    s2.classList.toggle('is-active', hasTasks && !_checkDiffInProgress && !_checkDiffResolveInProgress);
    s3.classList.toggle('is-active', _checkDiffInProgress || _checkDiffResolveInProgress);
    s1.classList.toggle('is-done', hasTasks);
    s2.classList.toggle('is-done', checkDiffRows.length > 0);
}

function handleEditTask(taskIndex) {
    _pendingEditIndex = taskIndex;
    const task = appState.tasks[taskIndex];
    document.getElementById('edit-task-id').value = task.taskId || '';
    document.getElementById('edit-task-name').value = task.taskName || '';
    new bootstrap.Modal(document.getElementById('editTaskModal')).show();
}

document.addEventListener('click', (event) => {
    const entryActionBtn = event.target.closest('button[data-entry-action][data-entry-id]');
    if (entryActionBtn) {
        handleCheckDiffEntryAction(entryActionBtn);
        return;
    }

    const errorToggle = event.target.closest('[data-check-error-key]');
    if (errorToggle && !event.target.closest('button[data-action][data-issue][data-date]')) {
        const key = errorToggle.getAttribute('data-check-error-key');
        if (key) {
            if (_expandedCheckDiffErrors.has(key)) {
                _expandedCheckDiffErrors.delete(key);
            } else {
                _expandedCheckDiffErrors.add(key);
            }
            renderCheckDiffRows();
            return;
        }
    }

    const mainRow = event.target.closest('tr[data-check-row-key]');
    if (mainRow && !event.target.closest('button')) {
        const key = mainRow.getAttribute('data-check-row-key');
        const row = checkDiffRows.find((item) => makeDiffKey(item.issue_id, item.spent_on) === key);
        if (key && row && row.status === 'done' && !row.error) {
            if (_collapsedCheckDiffEntries.has(key)) {
                _collapsedCheckDiffEntries.delete(key);
            } else {
                _collapsedCheckDiffEntries.add(key);
            }
            renderCheckDiffRows();
            return;
        }
    }

    const btn = event.target.closest('button[data-action][data-issue][data-date]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    const issueId = btn.getAttribute('data-issue');
    const spentOn = btn.getAttribute('data-date');
    if (!action || !issueId || !spentOn) return;
    applyResolutionForDiff(issueId, spentOn, action);
});

/* ============================================================
   Summary Dashboard — compute stats from checkDiffRows
   ============================================================ */
function renderCheckDiffSummary() {
    const el = document.getElementById('check-diff-summary');
    if (!el) return;
    if (checkDiffRows.length === 0) {
        el.hidden = true;
        return;
    }
    el.hidden = false;
    let same = 0, diff = 0, resolved = 0, error = 0;
    let totalWeb = 0, totalRedmine = 0;
    checkDiffRows.forEach((row) => {
        if (row.status === 'pending') return;
        if (row.error || row.sync_error) { error++; return; }
        totalWeb += parseFloat(row.web_hours || 0);
        totalRedmine += parseFloat(row.redmine_hours || 0);
        if (row.resolution === 'same') same++;
        else if (row.resolution === 'update_web' || row.resolution === 'accept_redmine') resolved++;
        else diff++;
    });
    document.getElementById('cds-same-count').textContent = String(same);
    document.getElementById('cds-diff-count').textContent = String(diff);
    document.getElementById('cds-resolved-count').textContent = String(resolved);
    document.getElementById('cds-error-count').textContent = String(error);
    document.getElementById('cds-total-web').textContent = totalWeb.toFixed(2);
    document.getElementById('cds-total-redmine').textContent = totalRedmine.toFixed(2);
    const delta = totalWeb - totalRedmine;
    const deltaEl = document.getElementById('cds-total-delta');
    const prefix = delta > 0 ? '+' : '';
    deltaEl.textContent = prefix + delta.toFixed(2);
    deltaEl.className = delta > 0 ? 'check-diff-delta-positive' : delta < 0 ? 'check-diff-delta-negative' : 'check-diff-delta-zero';
}

/* ============================================================
   Inline Diff Indicators — dots on the matrix table cells
   ============================================================ */

/** Build a lookup map from checkDiffRows keyed by issue_id__spent_on */
function _buildDiffLookup() {
    const map = new Map();
    checkDiffRows.forEach((row) => {
        map.set(makeDiffKey(row.issue_id, row.spent_on), row);
    });
    return map;
}

/** Returns the diff row for a given issue+date, or null */
function getDiffForCell(issueId, spentOn) {
    if (checkDiffRows.length === 0) return null;
    return checkDiffRows.find((r) => makeDiffKey(r.issue_id, r.spent_on) === makeDiffKey(issueId, spentOn)) || null;
}

/** Determine the CSS class suffix for a diff row's resolution state */
function _diffDotClass(row) {
    if (row.error || row.sync_error) return 'diff-badge-error';
    if (row.resolution === 'same') return 'diff-badge-same';
    if (row.resolution === 'update_web') return 'diff-badge-update-web';
    if (row.resolution === 'accept_redmine') return 'diff-badge-accept-redmine';
    return 'diff-badge-diff';
}

/** Determine the cell CSS class suffix for td tinting */
function _diffCellClass(row) {
    if (row.error || row.sync_error) return 'diff-cell-error';
    if (row.redmine_hours !== null && row.web_hours !== null && row.redmine_hours > row.web_hours) return 'diff-cell-redmine-greater';
    if (row.resolution === 'same') return 'diff-cell-same';
    if (row.resolution === 'update_web') return 'diff-cell-update-web';
    if (row.resolution === 'accept_redmine') return 'diff-cell-accept-redmine';
    return 'diff-cell-diff';
}

/** Short label for the badge */
function _diffBadgeLabel(row) {
    if (row.error || row.sync_error) return '⚠ Lỗi';
    if (row.redmine_hours !== null && row.web_hours !== null && row.redmine_hours > row.web_hours) return '⚠ Cần chỉnh sửa';
    if (row.resolution === 'same') return '✓ OK';
    if (row.resolution === 'update_web') return '↑ Web';
    if (row.resolution === 'accept_redmine') return '↓ RM';
    return '≠ Diff';
}

/** Build tooltip text for a diff row */
function _diffTipText(row) {
    if (row.error) return `Lỗi: ${row.error}`;
    if (row.sync_error) return `Không đồng bộ được: ${row.sync_error}`;
    const webH = Number(row.web_hours || 0).toFixed(2);
    const rmH = row.redmine_hours != null ? Number(row.redmine_hours).toFixed(2) : '—';
    const d = row.delta != null ? (row.delta > 0 ? '+' : '') + Number(row.delta).toFixed(2) : '—';
    let label = '';
    if (row.redmine_hours !== null && row.web_hours !== null && row.redmine_hours > row.web_hours) label = ' ⚠ Cần chỉnh sửa thủ công';
    else if (row.resolution === 'same') label = ' ✓';
    else if (row.resolution === 'update_web') label = ' → Web';
    else if (row.resolution === 'accept_redmine') label = ' → RM';
    return `Web: ${webH}h | RM: ${rmH}h | Δ ${d}h${label}`;
}

/**
 * Render/update inline diff dots on the matrix table cells.
 * Runs after checkDiffRows changes. Doesn't rebuild the table.
 */
function renderInlineDiffIndicators() {
    // Remove all existing td tint classes
    const DIFF_CELL_CLASSES = ['diff-cell-same','diff-cell-diff','diff-cell-redmine-greater','diff-cell-update-web','diff-cell-accept-redmine','diff-cell-error'];
    document.querySelectorAll('#matrix-table td').forEach((td) => td.classList.remove(...DIFF_CELL_CLASSES));

    if (checkDiffRows.length === 0) return;

    const lookup = _buildDiffLookup();

    // Walk through each input cell in the matrix table
    const inputs = document.querySelectorAll('#matrix-table input[data-row][data-col]');
    inputs.forEach((input) => {
        const taskIndex = Number(input.dataset.row);
        const colIndex = Number(input.dataset.col);
        const dateIndex = colIndex - 3;
        if (dateIndex < 0 || dateIndex >= appState.dates.length) return;

        const task = appState.tasks[taskIndex];
        if (!task) return;
        const issueId = String(task.taskId || '').trim();
        if (!issueId) return;
        const spentOn = appState.dates[dateIndex];
        if (!spentOn) return;

        const diffRow = lookup.get(makeDiffKey(issueId, spentOn));
        if (!diffRow) return;

        const td = input.closest('td');
        if (!td) return;

        // Tint the cell
        td.classList.add(_diffCellClass(diffRow));
    });
}

/* ============================================================
   Diff Popover — show/hide logic
   ============================================================ */
let _activeDiffPopoverRow = null;

function showDiffPopover(dotEl, diffRow) {
    const pop = document.getElementById('diff-popover');
    if (!pop) return;

    _activeDiffPopoverRow = diffRow;

    // Populate content
    document.getElementById('diff-popover-title').textContent = `Issue #${diffRow.issue_id} — ${diffRow.spent_on}`;
    document.getElementById('diff-popover-web').textContent = Number(diffRow.web_hours || 0).toFixed(2) + 'h';
    document.getElementById('diff-popover-redmine').textContent = diffRow.redmine_hours != null ? Number(diffRow.redmine_hours).toFixed(2) + 'h' : '—';

    const deltaVal = diffRow.delta;
    const deltaEl = document.getElementById('diff-popover-delta');
    if (deltaVal != null) {
        const prefix = deltaVal > 0 ? '▲ +' : deltaVal < 0 ? '▼ ' : '';
        deltaEl.textContent = prefix + Number(deltaVal).toFixed(2) + 'h';
        deltaEl.className = 'diff-popover-value ' + (deltaVal > 0 ? 'check-diff-delta-positive' : deltaVal < 0 ? 'check-diff-delta-negative' : 'check-diff-delta-zero');
    } else {
        deltaEl.textContent = '—';
        deltaEl.className = 'diff-popover-value';
    }

    // Show/hide actions vs status
    const actionsEl = document.getElementById('diff-popover-actions');
    const statusEl = document.getElementById('diff-popover-status');
    const isResolved = diffRow.resolution === 'same' || diffRow.resolution === 'update_web' || diffRow.resolution === 'accept_redmine';
    const isError = !!diffRow.error;

    if (isResolved || isError) {
        actionsEl.hidden = true;
        statusEl.hidden = false;
        if (isError) {
            statusEl.textContent = '❌ Lỗi check';
            statusEl.style.color = 'var(--danger)';
        } else if (diffRow.resolution === 'same') {
            statusEl.textContent = '✅ Giống nhau — không cần xử lý';
            statusEl.style.color = 'var(--success)';
        } else if (diffRow.resolution === 'update_web') {
            statusEl.textContent = '🔵 Đã chọn: Update theo Web';
            statusEl.style.color = 'var(--primary)';
        } else if (diffRow.resolution === 'accept_redmine') {
            statusEl.textContent = '🟣 Đã chọn: Chấp nhận Redmine';
            statusEl.style.color = 'var(--purple)';
        }
    } else {
        actionsEl.hidden = false;
        statusEl.hidden = true;
    }

    // Position near the dot
    const dotRect = dotEl.getBoundingClientRect();
    pop.hidden = false;
    const popW = pop.offsetWidth;
    const popH = pop.offsetHeight;
    let top = dotRect.bottom + 8;
    let left = dotRect.left - popW / 2 + dotRect.width / 2;

    // Keep within viewport
    if (left < 8) left = 8;
    if (left + popW > window.innerWidth - 8) left = window.innerWidth - popW - 8;
    if (top + popH > window.innerHeight - 8) {
        top = dotRect.top - popH - 8;
    }

    pop.style.top = top + 'px';
    pop.style.left = left + 'px';
}

function hideDiffPopover() {
    const pop = document.getElementById('diff-popover');
    if (pop) pop.hidden = true;
    _activeDiffPopoverRow = null;
}

// Wire up popover buttons and close
document.addEventListener('DOMContentLoaded', () => {
    const popClose = document.getElementById('diff-popover-close');
    if (popClose) popClose.addEventListener('click', hideDiffPopover);

    const btnWeb = document.getElementById('diff-popover-btn-web');
    if (btnWeb) {
        btnWeb.addEventListener('click', () => {
            if (!_activeDiffPopoverRow) return;
            applyResolutionForDiff(_activeDiffPopoverRow.issue_id, _activeDiffPopoverRow.spent_on, 'update_web');
            hideDiffPopover();
        });
    }
    const btnRM = document.getElementById('diff-popover-btn-redmine');
    if (btnRM) {
        btnRM.addEventListener('click', () => {
            if (!_activeDiffPopoverRow) return;
            applyResolutionForDiff(_activeDiffPopoverRow.issue_id, _activeDiffPopoverRow.spent_on, 'accept_redmine');
            hideDiffPopover();
        });
    }

    // Show popover on input focus
    document.addEventListener('focusin', (e) => {
        if (e.target.matches('#matrix-table input[data-row][data-col]')) {
            const td = e.target.closest('td');
            if (td && Array.from(td.classList).some(c => c.startsWith('diff-cell-'))) {
                const rowIdx = Number(e.target.dataset.row);
                const colIdx = Number(e.target.dataset.col);
                const dateIdx = colIdx - 3;
                if (dateIdx >= 0 && appState.tasks[rowIdx]) {
                    const issueId = String(appState.tasks[rowIdx].taskId || '').trim();
                    const spentOn = appState.dates[dateIdx];
                    const diffRow = getDiffForCell(issueId, spentOn);
                    if (diffRow) {
                        showDiffPopover(e.target, diffRow);
                        return;
                    }
                }
            }
        }
    });

    // Close popover when clicking outside
    document.addEventListener('click', (e) => {
        const pop = document.getElementById('diff-popover');
        if (!pop || pop.hidden) return;
        if (pop.contains(e.target)) return;
        if (e.target.matches('#matrix-table input[data-row][data-col]')) return;
        hideDiffPopover();
    });
});

function showAlert(message) {
    const modalBody = document.getElementById('customAlertModalBody');
    if (modalBody) {
        modalBody.innerText = message;
    }
    const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('customAlertModal'));
    modal.show();
}

function showToast(title, message, type = 'primary') {
  const toastEl = document.getElementById('liveToast');
  const toastTitle = document.getElementById('toast-title');
  const toastMessage = document.getElementById('toast-message');
  const toastIcon = document.getElementById('toast-icon');

  const icons = {
    success: 'bi-check-circle-fill text-success',
    danger: 'bi-x-circle-fill text-danger',
    warning: 'bi-exclamation-triangle-fill text-warning',
    info: 'bi-info-circle-fill text-primary',
    primary: 'bi-bell-fill text-primary'
  };

  const iconClass = icons[type] || icons.primary;
  toastIcon.className = `bi me-2 ${iconClass}`;

  if (typeof message === 'string' && message.includes('<')) {
    toastMessage.innerHTML = message;
  } else {
    toastMessage.innerText = message || '';
  }

  const toast = new bootstrap.Toast(toastEl);
  toast.show();
}
