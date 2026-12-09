import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Building2,
  CalendarDays,
  Camera,
  CircleCheck,
  Crown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  CircleX,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  FileText,
  Files,
  FolderOpen,
  Gauge,
  GripVertical,
  Heart,
  House,
  Image,
  Info,
  LayoutDashboard,
  ListChecks,
  ListFilter,
  LockKeyhole,
  LogIn,
  LogOut,
  MapPin,
  Megaphone,
  Menu,
  Monitor,
  MoreHorizontal,
  Moon,
  Plus,
  Pencil,
  Search,
  Sun,
  Tag,
  Trash2,
  TriangleAlert,
  UserPlus,
  UserRound,
  UserRoundX,
  Users,
  X,
  createIcons,
} from 'lucide';

const iconRegistry = {
  ArrowLeft,
  ArrowRight,
  Bell,
  Building2,
  CalendarDays,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleX,
  Crown,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  FileText,
  Files,
  FolderOpen,
  Gauge,
  GripVertical,
  Heart,
  House,
  Image,
  Info,
  LayoutDashboard,
  ListChecks,
  ListFilter,
  LockKeyhole,
  LogIn,
  LogOut,
  MapPin,
  Megaphone,
  Menu,
  Monitor,
  MoreHorizontal,
  Moon,
  Plus,
  Pencil,
  Search,
  Sun,
  Tag,
  Trash2,
  TriangleAlert,
  UserPlus,
  UserRound,
  UserRoundX,
  Users,
  X,
};

function initializeIcons(root = document) {
  const iconRoot = root?.matches?.('i[data-lucide]') ? root.parentElement : root;
  if (!iconRoot) return;

  createIcons({ icons: iconRegistry, root: iconRoot });
  iconRoot.querySelectorAll('svg[data-lucide]').forEach((icon) => {
    icon.removeAttribute('data-lucide');
  });
}

function replaceIcon(element, name) {
  if (!element || !element.parentElement) {
    throw new Error('A connected Lucide icon element is required.');
  }

  const placeholder = document.createElement('i');
  const classes = Array.from(element.classList)
    .filter((className) => className !== 'lucide' && !className.startsWith('lucide-'));
  if (classes.length) placeholder.className = classes.join(' ');
  Array.from(element.attributes).forEach(({ name: attributeName, value }) => {
    if (attributeName !== 'class' && attributeName !== 'data-lucide') {
      placeholder.setAttribute(attributeName, value);
    }
  });
  placeholder.setAttribute('data-lucide', name);
  element.replaceWith(placeholder);
  initializeIcons(placeholder.parentElement);
}

window.OrbitLucideIcons = Object.freeze({
  initialize: initializeIcons,
  replace: replaceIcon,
});

initializeIcons(document);

const iconObserver = new MutationObserver((records) => {
  records.forEach(({ addedNodes }) => {
    addedNodes.forEach((node) => {
      if (node.nodeType !== 1) return;
      if (node.matches('i[data-lucide]')) initializeIcons(node.parentElement);
      else if (node.querySelector('i[data-lucide]')) initializeIcons(node);
    });
  });
});
iconObserver.observe(document.body, { childList: true, subtree: true });
