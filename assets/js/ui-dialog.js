/**
 * PLN PUSHARLIS - Custom Branded Modal Dialog (Alert & Confirm)
 * Menggantikan pop-up alert() dan confirm() bawaan browser dengan modal modern bertema PLN.
 */

(function (global) {
  let overlayEl = null;
  let activeResolver = null;
  let keydownHandler = null;

  const TYPE_STYLES = {
    success: {
      icon: '✓',
      title: 'Berhasil',
      border: 'border-emerald-500/40',
      iconWrap: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
      btn: 'bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950'
    },
    error: {
      icon: '✕',
      title: 'Terjadi Kesalahan',
      border: 'border-rose-500/40',
      iconWrap: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
      btn: 'bg-gradient-to-r from-rose-500 to-pink-500 hover:from-rose-400 hover:to-pink-400 text-white'
    },
    warning: {
      icon: '⚠️',
      title: 'Perhatian',
      border: 'border-amber-500/40',
      iconWrap: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
      btn: 'bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950'
    },
    confirm: {
      icon: '❓',
      title: 'Konfirmasi',
      border: 'border-amber-500/40',
      iconWrap: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
      btn: 'bg-gradient-to-r from-rose-500 to-orange-500 hover:from-rose-400 hover:to-orange-400 text-white'
    },
    info: {
      icon: '⚡',
      title: 'Informasi Sistem',
      border: 'border-cyan-500/40',
      iconWrap: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
      btn: 'bg-gradient-to-r from-teal-500 to-cyan-500 hover:from-teal-400 hover:to-cyan-400 text-slate-950'
    }
  };

  function inferType(message, fallback) {
    if (fallback && TYPE_STYLES[fallback]) return fallback;
    const text = String(message || '').toLowerCase();
    if (text.includes('berhasil') || text.includes('luar biasa') || text.startsWith('✓')) return 'success';
    if (text.includes('gagal') || text.includes('salah') || text.includes('tidak dapat') || text.includes('tidak ditemukan')) return 'error';
    if (text.includes('peringatan') || text.includes('belum') || text.includes('wajib') || text.includes('sudah melakukan') || text.includes('memblokir')) return 'warning';
    return 'info';
  }

  function ensureOverlay() {
    if (overlayEl) return overlayEl;

    overlayEl = document.createElement('div');
    overlayEl.id = 'plnCustomDialog';
    overlayEl.className = 'fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm hidden';
    overlayEl.innerHTML = `
      <div id="plnDialogCard" class="w-full max-w-md rounded-3xl bg-slate-900 border border-slate-700 shadow-2xl p-6 text-center transform transition-all">
        <div id="plnDialogIconWrap" class="w-14 h-14 rounded-2xl border flex items-center justify-center text-2xl font-black mx-auto mb-4 shadow-lg"></div>
        <div class="text-[10px] font-extrabold uppercase tracking-widest text-cyan-400 mb-1">PT PLN (Persero) PUSHARLIS</div>
        <h3 id="plnDialogTitle" class="text-lg font-black text-white mb-2"></h3>
        <p id="plnDialogMessage" class="text-xs sm:text-sm text-slate-300 leading-relaxed whitespace-pre-line mb-6"></p>
        <div id="plnDialogActions" class="flex items-center justify-center gap-2.5">
          <button type="button" id="plnDialogCancel" class="hidden flex-1 py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs sm:text-sm border border-slate-700 transition-all"></button>
          <button type="button" id="plnDialogConfirm" class="flex-1 py-2.5 px-5 rounded-xl font-black text-xs sm:text-sm shadow-lg transition-all"></button>
        </div>
      </div>
    `;

    document.body.appendChild(overlayEl);
    return overlayEl;
  }

  function closeDialog(result) {
    if (!overlayEl) return;
    overlayEl.classList.add('hidden');
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler);
      keydownHandler = null;
    }
    const resolve = activeResolver;
    activeResolver = null;
    if (resolve) resolve(result);
  }

  function openDialog({ message, title, type, isConfirm, confirmText, cancelText }) {
    if (activeResolver) {
      closeDialog(false);
    }

    const root = ensureOverlay();
    const resolvedType = isConfirm ? (type || 'confirm') : inferType(message, type);
    const theme = TYPE_STYLES[resolvedType] || TYPE_STYLES.info;

    const card = document.getElementById('plnDialogCard');
    const iconWrap = document.getElementById('plnDialogIconWrap');
    const titleEl = document.getElementById('plnDialogTitle');
    const msgEl = document.getElementById('plnDialogMessage');
    const cancelBtn = document.getElementById('plnDialogCancel');
    const confirmBtn = document.getElementById('plnDialogConfirm');

    card.className = `w-full max-w-md rounded-3xl bg-slate-900 border ${theme.border} shadow-2xl p-6 text-center transform transition-all`;
    iconWrap.className = `w-14 h-14 rounded-2xl border flex items-center justify-center text-2xl font-black mx-auto mb-4 shadow-lg ${theme.iconWrap}`;
    iconWrap.textContent = theme.icon;

    titleEl.textContent = title || theme.title;
    msgEl.textContent = String(message == null ? '' : message).replace(/^✓\s*/, '');

    confirmBtn.className = `flex-1 py-2.5 px-5 rounded-xl font-black text-xs sm:text-sm shadow-lg transition-all ${theme.btn}`;
    confirmBtn.textContent = confirmText || (isConfirm ? 'Ya, Lanjutkan' : 'OK, Mengerti');

    if (isConfirm) {
      cancelBtn.classList.remove('hidden');
      cancelBtn.textContent = cancelText || 'Batal';
      cancelBtn.onclick = () => closeDialog(false);
    } else {
      cancelBtn.classList.add('hidden');
      cancelBtn.onclick = null;
    }

    confirmBtn.onclick = () => closeDialog(true);
    root.onclick = (e) => {
      if (e.target === root) closeDialog(false);
    };

    keydownHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDialog(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        closeDialog(true);
      }
    };
    document.addEventListener('keydown', keydownHandler);

    root.classList.remove('hidden');
    setTimeout(() => confirmBtn.focus(), 30);

    return new Promise((resolve) => {
      activeResolver = resolve;
    });
  }

  global.PLNDialog = {
    alert(message, options = {}) {
      return openDialog({
        message,
        title: options.title,
        type: options.type,
        isConfirm: false,
        confirmText: options.confirmText
      });
    },
    confirm(message, options = {}) {
      return openDialog({
        message,
        title: options.title,
        type: options.type || 'confirm',
        isConfirm: true,
        confirmText: options.confirmText,
        cancelText: options.cancelText
      });
    }
  };
})(window);
