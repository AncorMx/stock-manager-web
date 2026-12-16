'use client';

import React, { useCallback, useMemo, useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/utils/supabase/client';
import {
  computeFifo,
  type StockCost,
  errorText,
  formatMoney,
  formatMonth,
  ADJUSTMENT_REASONS,
  loadAdjustments,
  loadMovements,
  type AdjustmentReason,
  monthOf,
  parseMoney,
  summarize,
  type MonthSummary,
} from '@/lib/finance';
import BarcodeScanner from '@/app/components/BarcodeScanner';
import ImageCropper from '@/app/components/ImageCropper';
import { normalizeBarcode } from '@/lib/barcode';
import BrandSelect, { type Brand } from './BrandSelect';
import { inventoryValue, needsRestock, totalsByProduct, type StockRow } from '@/lib/business';
import {
  GENDERS,
  PRODUCT_KINDS,
  genderLabel,
  kindLabel,
  kindOf,
  productSubtitle,
  type Gender,
  type ProductKind,
} from '@/lib/productKinds';

/** Valor de la opción del selector de ubicación que abre "Nueva ubicación" */
const NEW_LOCATION_OPTION = '__nueva_ubicacion__';

/** Presentaciones de perfume más comunes, en mililitros */
const SIZE_OPTIONS_ML = [50, 60, 100, 125, 150, 200];
const DEFAULT_SIZE_ML = 100;
/** Incluye el valor actual por si el producto tiene una medida fuera de la lista */
const sizeOptions = (current: number) =>
  SIZE_OPTIONS_ML.includes(current) ? SIZE_OPTIONS_ML : [...SIZE_OPTIONS_ML, current].sort((a, b) => a - b);
import AccountDrawer, { type ViewMode } from './AccountDrawer';

// Instanciación única del cliente Supabase
const supabase = createClient();

const VIEW_MODE_KEY = 'inventory-view-mode';
const LOCATION_KEY = 'inventory-location';

// Interfaces de la base de datos
interface Location {
  id: string;
  name: string;
}

interface Product {
  id: string;
  name: string;
  description: string;
  created_at?: string;
  image_url?: string | null;
  unit_cost?: number | null;
  unit_price?: number | null;
  brand_id?: string | null;
  barcode?: string | null;
  size_ml?: number | null;
  min_stock?: number | null;
  kind?: ProductKind | null;
  gender?: Gender | null;
}

const segmentClass = (active: boolean) =>
  `flex-1 min-w-0 px-2 py-2.5 rounded-lg text-sm font-semibold transition ${
    active ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
  }`;

/** Tipo de producto: decide si se piden ml y categoría */
function KindPicker({ value, onChange }: { value: ProductKind; onChange: (k: ProductKind) => void }) {
  return (
    <div>
      <span className="block text-xs font-semibold text-zinc-300 mb-1.5">Tipo de producto</span>
      <div role="radiogroup" aria-label="Tipo de producto" className="flex gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-xl">
        {PRODUCT_KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            role="radio"
            aria-checked={value === k.id}
            onClick={() => onChange(k.id)}
            className={segmentClass(value === k.id)}
          >
            {k.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Categoría del perfume; al tocar la elegida se quita */
function GenderPicker({ value, onChange }: { value: Gender | ''; onChange: (g: Gender | '') => void }) {
  return (
    <div>
      <span className="block text-xs font-semibold text-zinc-300 mb-1.5">Categoría (opcional)</span>
      <div role="radiogroup" aria-label="Categoría" className="flex gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-xl">
        {GENDERS.map((g) => (
          <button
            key={g.id}
            type="button"
            role="radio"
            aria-checked={value === g.id}
            onClick={() => onChange(value === g.id ? '' : g.id)}
            className={segmentClass(value === g.id)}
          >
            {g.label}
          </button>
        ))}
      </div>
    </div>
  );
}

interface InventoryItem {
  id: string;
  product_id: string;
  location_id: string;
  quantity: number;
}

export default function DashboardPage() {
  const router = useRouter();

  // Estados de datos
  const [locations, setLocations] = useState<Location[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState<string>('');
  const [products, setProducts] = useState<Product[]>([]);
  // Stock de todas las ubicaciones (por pedir, valor del inventario y traspasos)
  const [allStock, setAllStock] = useState<StockRow[]>([]);
  const [newProductMinStock, setNewProductMinStock] = useState('');
  const [editMinStock, setEditMinStock] = useState('');
  const [transfer, setTransfer] = useState<{ from: string; to: string; qty: string; note: string } | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [isTransferring, setIsTransferring] = useState(false);
  const [removal, setRemoval] = useState<{ location: string; qty: string; reason: AdjustmentReason | ''; note: string } | null>(null);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [search, setSearch] = useState('');
  const [brandFilter, setBrandFilter] = useState<string>('');
  const [kindFilter, setKindFilter] = useState<ProductKind | ''>('');
  const [genderFilter, setGenderFilter] = useState<Gender | ''>('');
  const [inventory, setInventory] = useState<InventoryItem[]>([]);

  // Estados de interfaz
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  const [monthSummary, setMonthSummary] = useState<MonthSummary | null>(null);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('list');

  // Modal Bottom Sheet: Movimientos (+ / - Vender)
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeProduct, setActiveProduct] = useState<Product | null>(null);
  const [transactionType, setTransactionType] = useState<'in' | 'out'>('out');
  const [quantity, setQuantity] = useState<number>(1);
  const [transactionAmount, setTransactionAmount] = useState<string>('');
  const [amountEdited, setAmountEdited] = useState(false);

  // Modal Centrado: Nuevo Producto (FAB)
  const [isNewProductModalOpen, setIsNewProductModalOpen] = useState(false);
  // Producto del que se copian los datos al duplicar (null = producto en blanco)
  const [duplicateOf, setDuplicateOf] = useState<Product | null>(null);
  const newProductNameRef = React.useRef<HTMLInputElement>(null);
  const [newProductName, setNewProductName] = useState('');
  const [newProductBrandDesc, setNewProductBrandDesc] = useState('');
  const [newProductBrandId, setNewProductBrandId] = useState('');
  const [newProductBarcode, setNewProductBarcode] = useState('');
  const [newProductSize, setNewProductSize] = useState(DEFAULT_SIZE_ML);
  const [newProductKind, setNewProductKind] = useState<ProductKind>('perfume');
  const [newProductGender, setNewProductGender] = useState<Gender | ''>('');
  const [barcodeTarget, setBarcodeTarget] = useState<'newProductBarcode' | 'editBarcode' | null>(null);
  const [newProductLocationId, setNewProductLocationId] = useState('');
  const [newProductCost, setNewProductCost] = useState('');
  const [newProductPrice, setNewProductPrice] = useState('');
  const [newProductStock, setNewProductStock] = useState<number>(0);
  const [newProductFile, setNewProductFile] = useState<File | null>(null);
  const [newProductPreview, setNewProductPreview] = useState<string | null>(null);
  // Foto original del producto nuevo, para poder reajustarla
  const [newProductSource, setNewProductSource] = useState<File | null>(null);
  const [cropJob, setCropJob] = useState<{ source: Blob; target: 'new' | 'detail' } | null>(null);
  const [isLoadingCrop, setIsLoadingCrop] = useState(false);

  // Modal de Detalles del Producto
  const [selectedProductDetail, setSelectedProductDetail] = useState<Product | null>(null);
  const [isUploadingImage, setIsUploadingImage] = useState<boolean>(false);

  // CRUD en Modal de Detalles (Edición y Eliminación)
  const [isEditingInfo, setIsEditingInfo] = useState<boolean>(false);
  const [editName, setEditName] = useState<string>('');
  const [editBrand, setEditBrand] = useState<string>('');
  const [editBrandId, setEditBrandId] = useState('');
  const [editBarcode, setEditBarcode] = useState('');
  const [editSize, setEditSize] = useState(DEFAULT_SIZE_ML);
  const [editKind, setEditKind] = useState<ProductKind>('perfume');
  const [editGender, setEditGender] = useState<Gender | ''>('');
  const [editCost, setEditCost] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [isConfirmingDelete, setIsConfirmingDelete] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  // Modal: Nueva Ubicación
  const [isLocationModalOpen, setIsLocationModalOpen] = useState<boolean>(false);
  const [newLocationName, setNewLocationName] = useState<string>('');
  const [isCreatingLocation, setIsCreatingLocation] = useState<boolean>(false);

  // Helper para generar iniciales elegantes del perfume
  const getInitials = (name: string): string => {
    if (!name) return 'PF';
    const parts = name.trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  };

  // Verificar usuario autenticado
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      setUser(data?.user ?? null);
    });
  }, []);

  // Recuperar la vista elegida en este dispositivo
  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW_MODE_KEY) === 'grid') setViewMode('grid');
    } catch {
      // Almacenamiento no disponible: se usa la lista
    }
  }, []);

  const changeViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_KEY, mode);
    } catch {
      // La vista cambia igualmente, solo que no se recuerda
    }
  };

  // Cambia de ubicación y la recuerda en este dispositivo
  const selectLocation = (id: string) => {
    setSelectedLocationId(id);
    try {
      localStorage.setItem(LOCATION_KEY, id);
    } catch {
      // Sin almacenamiento, la ubicación cambia pero no se recuerda
    }
  };

  const handleSignedOut = () => {
    router.push('/login');
    router.refresh();
  };

  const isGrid = viewMode === 'grid';

  const brandName = (id?: string | null) => brands.find((b) => b.id === id)?.name;
  const addBrand = (brand: Brand) =>
    setBrands((prev) => [...prev, brand].sort((a, b) => a.name.localeCompare(b.name, 'es')));

  // Búsqueda sin distinguir mayúsculas ni acentos, por nombre, marca o notas
  const normalize = (text: string) =>
    text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const searchTerms = normalize(search).split(/\s+/).filter(Boolean);
  // Primero tipo y categoría; las marcas que se ofrecen son las de ese tipo
  const productsOfKind = products.filter(
    (p) => (!kindFilter || kindOf(p) === kindFilter) && (!genderFilter || p.gender === genderFilter)
  );
  const visibleProducts = productsOfKind.filter((p) => {
    if (brandFilter === 'none' ? p.brand_id : brandFilter && p.brand_id !== brandFilter) return false;
    const text = normalize(
      `${p.name} ${brandName(p.brand_id) ?? ''} ${p.description ?? ''} ${p.barcode ?? ''} ${kindLabel(kindOf(p))} ${genderLabel(p.gender) ?? ''}`
    );
    return searchTerms.every((t) => text.includes(t));
  });
  const brandsInUse = brands.filter((b) => productsOfKind.some((p) => p.brand_id === b.id));
  const hasUnbranded = productsOfKind.some((p) => !p.brand_id);
  const kindsInUse = PRODUCT_KINDS.filter((k) => products.some((p) => kindOf(p) === k.id));
  const selectKindFilter = (kind: ProductKind | '') => {
    setKindFilter(kind);
    setGenderFilter('');
    setBrandFilter('');
  };
  const productsLayout = isGrid
    ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3'
    : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4';

  // Ganancia bruta del mes en curso y costo real de lo que hay en stock
  const [stockCost, setStockCost] = useState<Map<string, StockCost> | undefined>(undefined);
  const refreshSummary = useCallback(async () => {
    try {
      const [moves, adjustments] = await Promise.all([loadMovements(supabase), loadAdjustments(supabase)]);
      const { sales, stockCost: cost } = computeFifo(moves, adjustments);
      setMonthSummary(summarize(monthOf(new Date()), sales));
      setStockCost(cost);
      setSummaryFailed(false);
    } catch (err: unknown) {
      console.error('Error al calcular la ganancia:', err);
      setSummaryFailed(true);
    }
  }, []);

  useEffect(() => {
    refreshSummary();
  }, [refreshSummary]);

  // Consulta de inventario y productos para la ubicación seleccionada
  const fetchInventoryAndProducts = async (locationId: string) => {
    if (!locationId) return;
    try {
      setIsLoading(true);
      setErrorMessage(null);

      // 1. Obtener productos con image_url
      const { data: prodsData, error: prodsError } = await supabase
        .from('products')
        .select('id, name, description, created_at, image_url, unit_cost, unit_price, brand_id, barcode, size_ml, min_stock, kind, gender')
        .is('archived_at', null)
        .order('name', { ascending: true });

      if (prodsError) throw prodsError;

      // 2. Obtener inventario de la ubicación activa
      const { data: invData, error: invError } = await supabase
        .from('inventory')
        .select('id, product_id, location_id, quantity')
        .eq('location_id', locationId);

      if (invError) throw invError;

      // 3. Stock de todas las ubicaciones
      const { data: allData, error: allError } = await supabase
        .from('inventory')
        .select('product_id, location_id, quantity');
      if (allError) throw allError;

      setProducts(prodsData || []);
      setInventory(invData || []);
      setAllStock((allData || []) as StockRow[]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error al consultar inventario';
      console.error('Error fetching inventory:', msg);
      setErrorMessage(msg);
    } finally {
      setIsLoading(false);
    }
  };

  // Cargar ubicaciones iniciales
  const fetchLocations = async () => {
    try {
      setErrorMessage(null);
      const { data, error } = await supabase
        .from('locations')
        .select('id, name')
        .order('name', { ascending: true });

      if (error) throw error;

      if (data && data.length > 0) {
        setLocations(data);
        // Volver a la última ubicación usada, si todavía existe
        let saved: string | null = null;
        try {
          saved = localStorage.getItem(LOCATION_KEY);
        } catch {
          // Almacenamiento no disponible: se usa la primera
        }
        const initial = data.find((loc) => String(loc.id) === saved) ?? data[0];
        setSelectedLocationId(initial.id);
        setNewProductLocationId(initial.id);
      } else {
        setLocations([]);
        setIsLoading(false);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error al cargar ubicaciones';
      console.error('Error fetching locations:', msg);
      setErrorMessage(msg);
      setIsLoading(false);
    }
  };

  const fetchBrands = async () => {
    const { data, error } = await supabase.from('brands').select('id, name').order('name', { ascending: true });
    if (error) {
      console.error('Error al cargar marcas:', error.message);
      return;
    }
    setBrands(data ?? []);
  };

  useEffect(() => {
    fetchLocations();
    fetchBrands();
  }, []);

  useEffect(() => {
    if (selectedLocationId) {
      fetchInventoryAndProducts(selectedLocationId);
    }
  }, [selectedLocationId]);

  // Helper stock
  const stockTotals = useMemo(() => totalsByProduct(allStock), [allStock]);
  const totalStock = (productId: string) => stockTotals.get(String(productId)) ?? 0;
  const stockAt = (productId: string, locationId: string) =>
    allStock
      .filter((s) => String(s.product_id) === String(productId) && String(s.location_id) === String(locationId))
      .reduce((acc, s) => acc + (Number(s.quantity) || 0), 0);
  const restockCount = useMemo(
    () => products.filter((p) => needsRestock(p, stockTotals.get(String(p.id)) ?? 0)).length,
    [products, stockTotals]
  );
  const stockValue = useMemo(() => inventoryValue(products, allStock, stockCost).total, [products, allStock, stockCost]);

  /** Texto del stock mínimo: vacío = sin aviso; si no, entero de 0 a 9999 */
  const parseMinStock = (text: string): number | null | undefined => {
    if (text.trim() === '') return null;
    const n = Number(text);
    return Number.isInteger(n) && n >= 0 && n <= 9999 ? n : undefined;
  };

  const openTransfer = (productId: string) => {
    const withStock = locations.filter((l) => stockAt(productId, l.id) > 0);
    const from = withStock.find((l) => String(l.id) === String(selectedLocationId)) ?? withStock[0];
    if (!from) return;
    const to = locations.find((l) => String(l.id) !== String(from.id));
    if (!to) return;
    setRemoval(null);
    setTransferError(null);
    setTransfer({ from: String(from.id), to: String(to.id), qty: '1', note: '' });
  };

  const submitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transfer || !selectedProductDetail) return;
    const available = stockAt(selectedProductDetail.id, transfer.from);
    const qty = Number(transfer.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      setTransferError('Indica cuántas unidades vas a mover.');
      return;
    }
    if (qty > available) {
      setTransferError(`Solo hay ${available} en el origen.`);
      return;
    }
    if (transfer.from === transfer.to) {
      setTransferError('Elige dos ubicaciones distintas.');
      return;
    }
    try {
      setIsTransferring(true);
      setTransferError(null);
      const { error } = await supabase.rpc('transfer_stock', {
        p_product: selectedProductDetail.id,
        p_from: transfer.from,
        p_to: transfer.to,
        p_quantity: qty,
        p_note: transfer.note.trim() || null,
      });
      if (error) throw error;
      setTransfer(null);
      await fetchInventoryAndProducts(selectedLocationId);
    } catch (err: unknown) {
      setTransferError(errorText(err, 'No se pudo hacer el traspaso.'));
    } finally {
      setIsTransferring(false);
    }
  };

  const openRemoval = (productId: string) => {
    const withStock = locations.filter((l) => stockAt(productId, l.id) > 0);
    const from = withStock.find((l) => String(l.id) === String(selectedLocationId)) ?? withStock[0];
    if (!from) return;
    setTransfer(null);
    setRemovalError(null);
    setRemoval({ location: String(from.id), qty: '1', reason: '', note: '' });
  };

  const submitRemoval = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!removal || !selectedProductDetail) return;
    const available = stockAt(selectedProductDetail.id, removal.location);
    const qty = Number(removal.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      setRemovalError('Indica cuántas unidades vas a quitar.');
      return;
    }
    if (qty > available) {
      setRemovalError(`Solo hay ${available} en esa ubicación.`);
      return;
    }
    if (!removal.reason) {
      setRemovalError('Elige el motivo.');
      return;
    }
    try {
      setIsRemoving(true);
      setRemovalError(null);
      const { error } = await supabase.rpc('adjust_stock', {
        p_product: selectedProductDetail.id,
        p_location: removal.location,
        p_quantity: qty,
        p_reason: removal.reason,
        p_note: removal.note.trim() || null,
      });
      if (error) throw error;
      setRemoval(null);
      await Promise.all([fetchInventoryAndProducts(selectedLocationId), refreshSummary()]);
    } catch (err: unknown) {
      setRemovalError(errorText(err, 'No se pudieron quitar las unidades.'));
    } finally {
      setIsRemoving(false);
    }
  };

  const getProductStock = (productId: string): number => {
    const item = inventory.find(
      (inv) => inv.product_id === productId && inv.location_id === selectedLocationId
    );
    return item ? item.quantity : 0;
  };

  // Importe total sugerido según el precio o el costo por unidad
  const suggestedAmount = (product: Product, type: 'in' | 'out', units: number): string => {
    const unit = type === 'in' ? product.unit_cost : product.unit_price;
    return unit === null || unit === undefined || !(Number(unit) > 0) ? '' : String(Math.round(Number(unit) * units * 100) / 100);
  };

  // Abrir Bottom Sheet
  const handleOpenTransaction = (product: Product, type: 'in' | 'out') => {
    setActiveProduct(product);
    setTransactionType(type);
    setQuantity(1);
    setAmountEdited(false);
    setTransactionAmount(suggestedAmount(product, type, 1));
    setIsModalOpen(true);
  };

  // Al cambiar la cantidad se recalcula el total, salvo que se haya escrito a mano
  const changeQuantity = (next: number) => {
    setQuantity(next);
    if (activeProduct && !amountEdited) {
      setTransactionAmount(suggestedAmount(activeProduct, transactionType, next));
    }
  };

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setActiveProduct(null);
    setTransactionAmount('');
  };

  // Confirmar Transacción (Entrada o Venta): stock e historial se guardan juntos
  const handleConfirmTransaction = async () => {
    if (!activeProduct || !selectedLocationId || quantity <= 0) return;
    const total = parseMoney(transactionAmount);
    if (total === null) {
      alert(transactionType === 'in' ? 'Indica el costo total de compra.' : 'Indica el precio total de venta.');
      return;
    }

    try {
      setIsSubmitting(true);
      const { error } = await supabase.rpc('register_movement', {
        p_product: activeProduct.id,
        p_location: selectedLocationId,
        p_type: transactionType,
        p_quantity: quantity,
        p_total: total,
      });
      if (error) throw error;

      handleCloseModal();
      await Promise.all([fetchInventoryAndProducts(selectedLocationId), refreshSummary()]);
    } catch (err: unknown) {
      console.error('Error in handleConfirmTransaction:', err);
      alert(`No se pudo procesar el movimiento: ${errorText(err, 'error desconocido')}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Descargar la foto actual para reajustarla
  const openCropForCurrent = async (imageUrl: string) => {
    try {
      setIsLoadingCrop(true);
      const res = await fetch(imageUrl, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setCropJob({ source: await res.blob(), target: 'detail' });
    } catch (err: unknown) {
      console.error('Error al abrir la foto:', err);
      alert('No se pudo abrir la foto actual. Puedes subirla de nuevo con "Cambiar foto".');
    } finally {
      setIsLoadingCrop(false);
    }
  };

  // Subir o cambiar foto en Supabase Storage
  const handleUploadProductImage = async (file: File, productId: string) => {
    try {
      setIsUploadingImage(true);
      const fileExt = file.name.split('.').pop() || 'jpg';
      const fileName = `${productId}-${Date.now()}.${fileExt}`;

      // 1. Subir al bucket
      const { error: uploadError } = await supabase.storage
        .from('product-images')
        .upload(fileName, file, {
          cacheControl: '3600',
          upsert: true,
        });

      if (uploadError) throw uploadError;

      // 2. Obtener URL pública
      const { data: urlData } = supabase.storage
        .from('product-images')
        .getPublicUrl(fileName);

      const publicUrl = urlData.publicUrl;

      // 3. Actualizar BD
      const { error: dbError } = await supabase
        .from('products')
        .update({ image_url: publicUrl })
        .eq('id', productId);

      if (dbError) throw dbError;

      // 4. Actualizar estado local
      setProducts((prev) =>
        prev.map((p) => (p.id === productId ? { ...p, image_url: publicUrl } : p))
      );

      setSelectedProductDetail((prev) =>
        prev && prev.id === productId ? { ...prev, image_url: publicUrl } : prev
      );
    } catch (err: unknown) {
      console.error('Error al subir imagen:', err);
      const msg = err instanceof Error ? err.message : 'Error al subir la imagen';
      alert(
        `No se pudo subir la foto: ${msg}`
      );
    } finally {
      setIsUploadingImage(false);
    }
  };

  // Guardar edición de datos de producto (CRUD: Update)
  const handleSaveProductEdit = async () => {
    if (!selectedProductDetail) return;
    if (!editName.trim()) {
      alert('El nombre del perfume no puede estar vacío.');
      return;
    }

    // Los precios son opcionales al editar; si se escriben, deben ser válidos
    const unitCost = parseMoney(editCost);
    const unitPrice = parseMoney(editPrice);
    if ((editCost.trim() && unitCost === null) || (editPrice.trim() && unitPrice === null)) {
      alert('Revisa el costo y el precio: deben ser números positivos.');
      return;
    }
    const barcode = editBarcode.trim() ? normalizeBarcode(editBarcode) : null;
    if (editBarcode.trim() && !barcode) {
      alert('El código de barras no es válido.');
      return;
    }
    const minStock = parseMinStock(editMinStock);
    if (minStock === undefined) {
      alert('El aviso de stock debe ser un número entero entre 0 y 9999.');
      return;
    }

    try {
      setIsSubmitting(true);
      const updatedData = {
        name: editName.trim(),
        description: editBrand.trim(),
        unit_cost: unitCost,
        unit_price: unitPrice,
        brand_id: editBrandId || null,
        barcode,
        size_ml: editKind === 'perfume' ? editSize : null,
        min_stock: minStock,
        kind: editKind,
        gender: editKind === 'perfume' ? editGender || null : null,
      };

      const { data: saved, error } = await supabase
        .from('products')
        .update(updatedData)
        .eq('id', selectedProductDetail.id)
        .select('id');

      if (error) throw error.code === '23505' ? new Error('Ese código de barras ya pertenece a otro producto.') : error;
      if (!saved || saved.length === 0) throw new Error('No se guardó ningún cambio. Actualiza la página.');

      // Actualizar estados
      setProducts((prev) =>
        prev.map((p) => (p.id === selectedProductDetail.id ? { ...p, ...updatedData } : p))
      );

      setSelectedProductDetail((prev) => (prev ? { ...prev, ...updatedData } : null));
      setIsEditingInfo(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error al editar el producto';
      console.error('Error updating product:', msg);
      alert(`No se pudo actualizar: ${msg}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Archivar producto: sale del catálogo pero conserva su historial de ventas
  const handleArchiveProduct = async (productId: string) => {
    try {
      setIsDeleting(true);

      const { error } = await supabase
        .from('products')
        .update({ archived_at: new Date().toISOString() })
        .eq('id', productId);
      if (error) throw error;

      // Actualizar estados locales
      setProducts((prev) => prev.filter((p) => p.id !== productId));
      setInventory((prev) => prev.filter((i) => i.product_id !== productId));

      setSelectedProductDetail(null);
      setIsConfirmingDelete(false);
    } catch (err: unknown) {
      const msg = errorText(err, 'error desconocido');
      console.error('Error archiving product:', msg);
      alert(`No se pudo quitar el producto: ${msg}`);
    } finally {
      setIsDeleting(false);
    }
  };

  // Crear nueva ubicación en Supabase
  const handleCreateLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLocationName.trim()) {
      alert('Por favor ingresa un nombre para la ubicación.');
      return;
    }

    try {
      setIsCreatingLocation(true);
      const { data, error } = await supabase
        .from('locations')
        .insert({ name: newLocationName.trim() })
        .select()
        .single();

      if (error) throw error;

      if (data) {
        setLocations((prev) => [...prev, data]);
        selectLocation(data.id);
        setNewProductLocationId(data.id);
      } else {
        await fetchLocations();
      }

      setIsLocationModalOpen(false);
      setNewLocationName('');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error al crear la ubicación';
      console.error('Error creating location:', msg);
      alert(`No se pudo crear la ubicación: ${msg}`);
    } finally {
      setIsCreatingLocation(false);
    }
  };

  // Crear producto desde el FAB (+)
  /** Abre el formulario de producto nuevo, en blanco o con los datos de otro para duplicarlo */
  const openNewProduct = (copy?: Product) => {
    setDuplicateOf(copy ?? null);
    setNewProductName(copy?.name ?? '');
    setNewProductBrandDesc(copy?.description ?? '');
    setNewProductFile(null);
    setNewProductPreview(null);
    setNewProductSource(null);
    setNewProductStock(0);
    setNewProductCost(copy?.unit_cost != null ? String(copy.unit_cost) : '');
    setNewProductPrice(copy?.unit_price != null ? String(copy.unit_price) : '');
    // El código de barras es de cada perfume: no se copia
    setNewProductBarcode('');
    setNewProductSize(copy?.size_ml ?? DEFAULT_SIZE_ML);
    // Un producto nuevo toma el tipo y la categoría que estás filtrando
    setNewProductKind(copy ? kindOf(copy) : kindFilter || 'perfume');
    setNewProductGender(copy ? copy.gender ?? '' : kindFilter === 'perfume' ? genderFilter : '');
    setNewProductMinStock(copy?.min_stock != null ? String(copy.min_stock) : '');
    setNewProductBrandId(copy ? copy.brand_id ?? '' : brandFilter && brandFilter !== 'none' ? brandFilter : '');
    setNewProductLocationId(selectedLocationId);
    setIsNewProductModalOpen(true);
    if (copy) {
      // Deja el nombre seleccionado para escribir el nuevo directamente
      setTimeout(() => {
        newProductNameRef.current?.focus();
        newProductNameRef.current?.select();
      }, 50);
    }
  };

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetLocationId = newProductLocationId || selectedLocationId;

    if (!newProductName.trim()) {
      alert('Por favor ingresa el nombre del producto.');
      return;
    }
    const sameName = (a: string) => a.trim().toLowerCase() === newProductName.trim().toLowerCase();
    if (
      duplicateOf &&
      products.some((p) => sameName(p.name) && (p.brand_id ?? '') === newProductBrandId) &&
      !confirm('Ya tienes un perfume con ese nombre y marca. ¿Crear otro igual?')
    ) {
      return;
    }

    const unitCost = parseMoney(newProductCost);
    const unitPrice = parseMoney(newProductPrice);
    if (unitCost === null || unitPrice === null) {
      alert('Indica el costo y el precio de venta por unidad.');
      return;
    }
    if (
      (unitCost === 0 || unitPrice === 0) &&
      !confirm(
        `${unitCost === 0 && unitPrice === 0 ? 'El costo y el precio están' : unitCost === 0 ? 'El costo está' : 'El precio de venta está'} en 0. ¿Guardar así? Podrás cambiarlo después al editar el producto.`
      )
    ) {
      return;
    }
    const newBarcode = newProductBarcode.trim() ? normalizeBarcode(newProductBarcode) : null;
    if (newProductBarcode.trim() && !newBarcode) {
      alert('El código de barras no es válido.');
      return;
    }
    const newMinStock = parseMinStock(newProductMinStock);
    if (newMinStock === undefined) {
      alert('El aviso de stock debe ser un número entero entre 0 y 9999.');
      return;
    }

    try {
      setIsSubmitting(true);

      let uploadedUrl: string | null = null;
      if (newProductFile) {
        const fileExt = newProductFile.name.split('.').pop() || 'jpg';
        const fileName = `new-${Date.now()}.${fileExt}`;

        const { error: uploadErr } = await supabase.storage
          .from('product-images')
          .upload(fileName, newProductFile, {
            cacheControl: '3600',
            upsert: true,
          });

        if (!uploadErr) {
          const { data: urlData } = supabase.storage
            .from('product-images')
            .getPublicUrl(fileName);
          uploadedUrl = urlData.publicUrl;
        } else {
          console.warn('Aviso al subir foto inicial:', uploadErr);
        }
      }

      // Producto, stock inicial y entrada con su costo se guardan juntos
      const { error: createError } = await supabase.rpc('create_product', {
        p_name: newProductName.trim(),
        p_description: newProductBrandDesc.trim(),
        p_image_url: uploadedUrl,
        p_unit_cost: unitCost,
        p_unit_price: unitPrice,
        p_location: targetLocationId,
        p_stock: Math.max(0, Number(newProductStock) || 0),
        p_brand: newProductBrandId || null,
        p_barcode: newBarcode,
        p_size_ml: newProductKind === 'perfume' ? newProductSize : null,
        p_min_stock: newMinStock,
        p_kind: newProductKind,
        p_gender: newProductKind === 'perfume' ? newProductGender || null : null,
      });
      if (createError) throw createError;

      await fetchInventoryAndProducts(selectedLocationId);

      setIsNewProductModalOpen(false);
      setNewProductName('');
      setNewProductBrandDesc('');
      setNewProductFile(null);
      setNewProductPreview(null);
      setNewProductSource(null);
      setNewProductStock(0);
      setNewProductCost('0');
      setNewProductPrice('0');
    } catch (err: unknown) {
      const errorObj = err as { message?: string; details?: string };
      const msg = errorObj?.message || errorObj?.details || 'Error al crear producto';
      console.error('Error creating product:', err);
      alert(`Error al registrar producto: ${msg}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const currentLocation = locations.find((l) => l.id === selectedLocationId);
  const activeStock = activeProduct ? getProductStock(activeProduct.id) : 0;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col font-sans safe-page safe-page-fab selection:bg-zinc-800">
      <main className="w-full max-w-6xl mx-auto safe-main">
        {/* Header */}
        <header className="mb-6 sm:mb-8 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-100">
                Inventario
              </h1>
            </div>

            <div className="flex items-center gap-2">
              {isLoading && (
                <span className="text-xs text-zinc-500 animate-pulse hidden sm:inline">
                  Sincronizando...
                </span>
              )}
              <Link
                href="/quick"
                aria-label="Venta rápida"
                title="Venta rápida"
                className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-emerald-400 hover:border-zinc-700 transition-all"
              >
                <svg className="w-5 h-5 stroke-current" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 7V5a1 1 0 011-1h2M17 4h2a1 1 0 011 1v2M20 17v2a1 1 0 01-1 1h-2M7 20H5a1 1 0 01-1-1v-2M8 8v8M11 8v8M14 8v8M17 8v8" />
                </svg>
              </Link>
              <Link
                href="/finances"
                className="inline-flex items-center gap-2 text-xs font-semibold px-3.5 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 transition-all shadow-sm"
              >
                <svg
                  className="w-4 h-4 text-emerald-400 stroke-current"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                Finanzas
              </Link>

              <button
                type="button"
                onClick={() => setIsAccountOpen(true)}
                aria-label="Abrir mi cuenta"
                title="Mi cuenta"
                className="p-2.5 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 transition-all"
              >
                <svg className="w-5 h-5 stroke-current" fill="none" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM5 21a7 7 0 0114 0"
                  />
                </svg>
              </button>
            </div>
          </div>

          {/* Búsqueda y filtro por marca */}
          <div className="space-y-3">
            <div className="relative">
              <svg
                className="w-4 h-4 text-zinc-500 stroke-current absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
                fill="none"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
              </svg>
              <input
                type="search"
                enterKeyHint="search"
                aria-label="Buscar producto"
                placeholder="Buscar por nombre, marca o nota"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl pl-11 pr-4 py-3 text-base text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-700"
              />
            </div>

            {(kindsInUse.length > 1 || kindFilter) && (
              <div role="group" aria-label="Filtrar por tipo" className="flex gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-xl">
                {[{ id: '' as const, plural: 'Todo' }, ...kindsInUse].map((k) => (
                  <button
                    key={k.id || 'all'}
                    type="button"
                    aria-pressed={kindFilter === k.id}
                    onClick={() => selectKindFilter(k.id)}
                    className={segmentClass(kindFilter === k.id)}
                  >
                    {k.plural}
                  </button>
                ))}
              </div>
            )}

            {(kindFilter === 'perfume' || (kindsInUse.length <= 1 && !kindFilter)) &&
              products.some((p) => kindOf(p) === 'perfume' && p.gender) && (
              <div role="group" aria-label="Filtrar por categoría" className="flex gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-xl">
                {[{ id: '' as const, label: 'Todos' }, ...GENDERS].map((g) => (
                  <button
                    key={g.id || 'all'}
                    type="button"
                    aria-pressed={genderFilter === g.id}
                    onClick={() => {
                      setGenderFilter(g.id);
                      setBrandFilter('');
                    }}
                    className={`flex-1 min-w-0 px-1 py-2 rounded-lg text-xs font-semibold transition ${
                      genderFilter === g.id ? 'bg-emerald-500/20 text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            )}

            {(brandsInUse.length > 0 || brandFilter) && (
              <div role="group" aria-label="Filtrar por marca" className="flex gap-2 overflow-x-auto -mx-1 px-1 pb-1">
                {[
                  { id: '', name: 'Todas' },
                  ...brandsInUse,
                  ...(hasUnbranded ? [{ id: 'none', name: 'Sin marca' }] : []),
                ].map((b) => (
                  <button
                    key={b.id || 'all'}
                    type="button"
                    aria-pressed={brandFilter === b.id}
                    onClick={() => setBrandFilter(b.id)}
                    className={`shrink-0 px-3.5 py-2 rounded-full border text-xs font-semibold transition ${
                      brandFilter === b.id
                        ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                        : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    {b.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Selector de Ubicación; la última opción crea una nueva */}
          <div className="flex items-center gap-2 max-w-sm">
            <div className="relative flex-1 min-w-0">
              <svg
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 stroke-current"
                fill="none"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17.657 16.657L13.414 20.9a2 2 0 01-2.828 0l-4.243-4.243a8 8 0 1111.314 0z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              <select
                aria-label="Ubicación"
                value={locations.length === 0 ? '' : selectedLocationId}
                onChange={(e) => {
                  if (e.target.value === NEW_LOCATION_OPTION) {
                    // El select es controlado: vuelve solo a la ubicación actual
                    setNewLocationName('');
                    setIsLocationModalOpen(true);
                    return;
                  }
                  selectLocation(e.target.value);
                }}
                className="w-full appearance-none bg-zinc-900 border border-zinc-800 text-zinc-200 text-sm font-medium rounded-xl pl-10 pr-10 py-3 focus:outline-none focus:ring-2 focus:ring-zinc-700 transition cursor-pointer shadow-sm"
              >
                {locations.length === 0 && (
                  <option value="" disabled>
                    Sin ubicaciones
                  </option>
                )}
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id} className="bg-zinc-900 text-zinc-200">
                    {loc.name}
                  </option>
                ))}
                <option value={NEW_LOCATION_OPTION} className="bg-zinc-900 text-emerald-400">
                  ＋ Añadir ubicación…
                </option>
              </select>
              <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3.5 text-zinc-400">
                <svg className="w-4 h-4 fill-current" viewBox="0 0 20 20">
                  <path
                    fillRule="evenodd"
                    d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z"
                    clipRule="evenodd"
                  />
                </svg>
              </div>
            </div>

            <button
              type="button"
              onClick={() => changeViewMode(isGrid ? 'list' : 'grid')}
              aria-label={isGrid ? 'Cambiar a vista de lista' : 'Cambiar a vista de cuadrícula'}
              title={isGrid ? 'Vista de lista' : 'Vista de cuadrícula'}
              className="p-3 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 transition active:scale-95 shadow-sm shrink-0"
            >
              <svg className="w-4 h-4 stroke-current" fill="none" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d={isGrid ? 'M4 6h16M4 12h16M4 18h16' : 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z'}
                />
              </svg>
            </button>
          </div>

          {errorMessage && (
            <div className="p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl text-xs text-rose-400">
              {errorMessage}
            </div>
          )}
        </header>

        {/* Ganancia bruta del mes en curso y resumen del negocio */}
        <div className="grid grid-cols-2 gap-3 mb-6">
        <Link
          href="/finances"
          className="block min-w-0 p-4 bg-zinc-900 border border-zinc-800 rounded-2xl hover:border-zinc-700 transition"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-zinc-400 truncate" title={formatMonth(monthOf(new Date()))}>Ganancia del mes</span>
            <span className="text-xs text-zinc-500 shrink-0" aria-hidden="true">
              Ver ›
            </span>
          </div>
          {summaryFailed ? (
            <p className="mt-1 text-sm text-rose-400">No se pudo calcular la ganancia.</p>
          ) : (
            <>
              <p
                className={`mt-1 text-xl font-bold break-words ${
                  (monthSummary?.profit ?? 0) < 0 ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {monthSummary ? formatMoney(monthSummary.profit) : '—'}
              </p>
              <p className="text-xs text-zinc-500 mt-0.5">
                {monthSummary
                  ? `Vendido ${formatMoney(monthSummary.revenue)} · Costo ${formatMoney(monthSummary.cost)}${
                      monthSummary.incomplete > 0 ? ' (incompleto)' : ''
                    }`
                  : 'Calculando...'}
              </p>
            </>
          )}
        </Link>
        <Link
          href="/business"
          className="block min-w-0 p-4 bg-zinc-900 border border-zinc-800 rounded-2xl hover:border-zinc-700 transition"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-zinc-400">Negocio</span>
            <span className="text-xs text-zinc-500 shrink-0" aria-hidden="true">
              Ver ›
            </span>
          </div>
          <p className={`mt-1 text-xl font-bold ${restockCount > 0 ? 'text-amber-400' : 'text-zinc-100'}`}>
            {restockCount > 0 ? `${restockCount} por pedir` : 'Todo en stock'}
          </p>
          <p className="text-xs text-zinc-500 mt-0.5 break-words">Inventario {formatMoney(stockValue.atCost)} a costo</p>
        </Link>
        </div>

        <Link
          href="/history"
          className="mb-5 -mt-2 flex items-center justify-between gap-3 px-4 py-3 bg-zinc-900 border border-zinc-800 rounded-2xl hover:border-zinc-700 transition"
        >
          <span className="min-w-0 flex items-center gap-2.5 text-sm font-semibold text-zinc-200">
            <svg className="w-4 h-4 shrink-0 text-zinc-400 stroke-current" fill="none" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            Historial de movimientos
          </span>
          <span className="shrink-0 text-xs text-zinc-500">Ver ›</span>
        </Link>

        {/* Grid de Productos */}
        {isLoading && products.length === 0 ? (
          <div className={productsLayout}>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div
                key={n}
                className={`bg-zinc-900/50 border border-zinc-800/60 rounded-2xl animate-pulse flex flex-col overflow-hidden ${isGrid ? '' : 'p-3'}`}
              >
                {isGrid ? (
                  <div className="aspect-square bg-zinc-800" />
                ) : (
                  <div className="flex items-center gap-3">
                    <div className="w-24 h-24 bg-zinc-800 rounded-xl" />
                    <div className="flex-1 space-y-2">
                      <div className="w-3/4 h-4 bg-zinc-800 rounded" />
                      <div className="w-1/2 h-3 bg-zinc-800/60 rounded" />
                    </div>
                  </div>
                )}
                <div className={`space-y-3 ${isGrid ? 'p-3' : 'pt-3'}`}>
                  {isGrid && (
                    <div className="space-y-2">
                      <div className="w-3/4 h-4 bg-zinc-800 rounded" />
                      <div className="w-1/2 h-3 bg-zinc-800/60 rounded" />
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="h-9 bg-zinc-800 rounded-xl" />
                    <div className="h-9 bg-zinc-800 rounded-xl" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : products.length > 0 && visibleProducts.length === 0 ? (
          <div className="text-center py-12 px-4 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl">
            <p className="text-zinc-300 font-medium">Ningún producto coincide con la búsqueda.</p>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setBrandFilter('');
                setKindFilter('');
                setGenderFilter('');
              }}
              className="mt-3 text-sm text-emerald-400"
            >
              Mostrar todos
            </button>
          </div>
        ) : products.length === 0 ? (
          <div className="text-center py-16 px-4 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl">
            <p className="text-zinc-300 font-medium">No hay productos registrados en el catálogo.</p>
            <p className="text-xs text-zinc-500 mt-1">Presiona el botón (+) para registrar el primero.</p>
          </div>
        ) : (
          <section className={productsLayout}>
            {(() => {
              // Primero lo que tiene stock en esta ubicación; dentro de cada grupo, por nombre
              const sorted = visibleProducts
                .map((p, i) => ({ p, i, inStock: getProductStock(p.id) > 0 }))
                .sort((a, b) => Number(b.inStock) - Number(a.inStock) || a.i - b.i);
              const firstOut = sorted.findIndex((x) => !x.inStock);
              return sorted.map(({ p: product }, index) => {
              const stock = getProductStock(product.id);
              const isOutOfStock = stock <= 0;
              const total = totalStock(product.id);
              // "Agotado" ya avisa cuando no queda nada; "Por pedir" marca lo que está por acabarse
              const lowStock = total > 0 && needsRestock(product, total);
              const subtitle = productSubtitle(product, brandName(product.brand_id));
              const isPerfume = kindOf(product) === 'perfume';
              const hasImage = !!product.image_url && product.image_url.trim() !== '';
              const photo = (
                <>
                  {hasImage ? (
                    <img
                      src={product.image_url!}
                      alt={product.name}
                      className="w-full h-full object-cover"
                      loading="lazy"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                        const fallback = e.currentTarget.nextElementSibling;
                        if (fallback) (fallback as HTMLElement).style.display = 'flex';
                      }}
                    />
                  ) : null}
                  <div
                    className={`w-full h-full flex-col items-center justify-center bg-gradient-to-br from-zinc-800 via-zinc-850 to-zinc-900 ${
                      hasImage ? 'hidden' : 'flex'
                    }`}
                  >
                    <svg
                      className={`${isGrid ? 'w-10 h-10' : 'w-6 h-6'} text-zinc-500 mb-1 stroke-current`}
                      fill="none"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="1.5"
                        d={
                          isPerfume
                            ? 'M10 3h4m-2 0v3m-4 3h8a2 2 0 012 2v8a3 3 0 01-3 3H9a3 3 0 01-3-3v-8a2 2 0 012-2z'
                            : 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4'
                        }
                      />
                    </svg>
                    <span className={`${isGrid ? 'text-sm' : 'text-[11px]'} font-bold tracking-wider text-zinc-400 uppercase`}>
                      {getInitials(product.name)}
                    </span>
                  </div>
                </>
              );
              const barcodeBadge = (
                <span
                  role="img"
                  aria-label={product.barcode ? 'Código de barras registrado' : 'Falta registrar el código de barras'}
                  title={product.barcode ? `Código: ${product.barcode}` : 'Sin código de barras'}
                  className={`absolute ${isGrid ? 'top-2 right-2 w-7 h-7' : 'bottom-1 right-1 w-6 h-6'} rounded-lg flex items-center justify-center ${
                    product.barcode ? 'bg-emerald-500 text-zinc-950' : 'bg-zinc-950/80 text-zinc-400 backdrop-blur-sm'
                  }`}
                >
                  <svg className="w-3.5 h-3.5 stroke-current" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 7V5a1 1 0 011-1h2M17 4h2a1 1 0 011 1v2M20 17v2a1 1 0 01-1 1h-2M7 20H5a1 1 0 01-1-1v-2M8 8v8M11 8v8M14 8v8M17 8v8" />
                    {!product.barcode && <path strokeLinecap="round" strokeWidth="2.5" d="M4 20L20 4" />}
                  </svg>
                </span>
              );

              return (
                <React.Fragment key={product.id}>
                {index === firstOut && firstOut > 0 && (
                  <div className="col-span-full flex items-center gap-3 pt-2">
                    <span className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">
                      Sin stock aquí · {sorted.length - firstOut}
                    </span>
                    <span className="flex-1 h-px bg-zinc-800" />
                  </div>
                )}
                <article
                  onClick={() => {
                    setSelectedProductDetail(product);
                    setIsEditingInfo(false);
                    setEditName(product.name);
                    setEditBrand(product.description || '');
                    setEditBrandId(product.brand_id ?? '');
                    setTransfer(null);
                    setRemoval(null);
                    setIsConfirmingDelete(false);
                  }}
                  className={`min-w-0 border rounded-2xl flex flex-col transition-all duration-200 shadow-sm cursor-pointer group ${
                    isGrid ? 'overflow-hidden' : 'p-3'
                  } ${
                    isOutOfStock
                      ? 'bg-zinc-900/40 border-zinc-800/60 hover:border-zinc-700/60'
                      : 'bg-zinc-900 border-zinc-800 hover:border-zinc-700/80 hover:bg-zinc-900/90'
                  }`}
                >
                  {isGrid ? (
                    <div className="relative aspect-square bg-zinc-800/90 overflow-hidden">
                      <div className={`w-full h-full ${isOutOfStock ? 'grayscale opacity-40' : ''}`}>{photo}</div>
                      <span
                        className={`absolute top-2 left-2 inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-bold leading-none ${
                          isOutOfStock
                            ? 'bg-zinc-950/80 text-zinc-400 backdrop-blur-sm'
                            : 'bg-emerald-500 text-zinc-950 shadow-md shadow-emerald-500/20'
                        }`}
                      >
                        {!isOutOfStock && <span className="w-1.5 h-1.5 rounded-full bg-zinc-950" aria-hidden="true" />}
                        {isOutOfStock ? 'Agotado' : `${stock} en stock`}
                      </span>
                      {barcodeBadge}
                      {lowStock && (
                        <span className="absolute bottom-2 left-2 px-2 py-1 rounded-lg bg-amber-400 text-zinc-950 text-[10px] font-bold uppercase tracking-wide leading-none">
                          Por pedir
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <div className="relative flex-shrink-0 w-24 h-24 rounded-xl overflow-hidden bg-zinc-800/90 border border-zinc-700/60">
                        <div className={`w-full h-full ${isOutOfStock ? 'grayscale opacity-40' : ''}`}>{photo}</div>
                        {barcodeBadge}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className={`font-semibold text-base leading-snug break-words line-clamp-2 ${isOutOfStock ? 'text-zinc-400' : 'text-zinc-100'}`}>
                          {product.name}
                        </h3>
                        <p className="text-xs text-zinc-400 mt-0.5 line-clamp-1">{subtitle}</p>
                        {lowStock && (
                          <span className="inline-block mt-1.5 px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 text-[10px] font-bold uppercase tracking-wide">
                            Por pedir
                          </span>
                        )}
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className={`text-2xl font-extrabold leading-none ${isOutOfStock ? 'text-zinc-600' : 'text-emerald-400'}`}>
                          {stock}
                        </p>
                        <span
                          className={`inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-bold ${
                            isOutOfStock ? 'text-zinc-500' : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {isOutOfStock ? 'Agotado' : 'En stock'}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className={`flex flex-col flex-1 ${isGrid ? 'p-3' : 'pt-3'}`}>
                  {isGrid && (
                    <div className="mb-3">
                      <h3 className={`font-semibold text-sm leading-snug break-words line-clamp-2 ${isOutOfStock ? 'text-zinc-400' : 'text-zinc-100'}`}>
                        {product.name}
                      </h3>
                      <p className="text-xs text-zinc-400 mt-0.5 line-clamp-1">{subtitle}</p>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 mt-auto">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenTransaction(product, 'in');
                      }}
                      className={`flex items-center justify-center py-2 ${isGrid ? 'px-1' : 'px-3'} rounded-xl text-sm font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500/20 active:scale-95 transition-all`}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenTransaction(product, 'out');
                      }}
                      disabled={isOutOfStock}
                      aria-label={isOutOfStock ? 'Vender (sin stock)' : 'Vender'}
                      className={`flex items-center justify-center py-2 ${isGrid ? 'px-1' : 'px-3'} rounded-xl text-sm font-medium bg-rose-500/10 text-rose-400 border border-rose-500/20 hover:bg-rose-500/20 active:scale-95 transition-all disabled:opacity-30 disabled:pointer-events-none`}
                    >
                      {isGrid ? 'Vender' : '− Vender'}
                    </button>
                  </div>
                  </div>
                </article>
                </React.Fragment>
              );
              });
            })()}
          </section>
        )}
      </main>

      {cropJob && (
        <ImageCropper
          source={cropJob.source}
          previewName={cropJob.target === 'detail' ? selectedProductDetail?.name : newProductName}
          previewBrand={brandName(cropJob.target === 'detail' ? selectedProductDetail?.brand_id : newProductBrandId)}
          onCancel={() => setCropJob(null)}
          onConfirm={(file, previewUrl) => {
            const job = cropJob;
            setCropJob(null);
            if (job.target === 'new') {
              setNewProductFile(file);
              setNewProductPreview(previewUrl);
            } else if (selectedProductDetail) {
              handleUploadProductImage(file, selectedProductDetail.id);
            }
          }}
        />
      )}

      {barcodeTarget && (
        <BarcodeScanner
          onDetected={(code) => (barcodeTarget === 'editBarcode' ? setEditBarcode(code) : setNewProductBarcode(code))}
          onClose={() => setBarcodeTarget(null)}
        />
      )}

      {isAccountOpen && (
        <AccountDrawer
          user={user}
          viewMode={viewMode}
          onViewModeChange={changeViewMode}
          onUserChange={setUser}
          onClose={() => setIsAccountOpen(false)}
          onSignedOut={handleSignedOut}
        />
      )}

      {/* FAB (+) */}
      <button
        type="button"
        onClick={() => openNewProduct()}
        aria-label="Añadir nuevo producto"
        className="fixed safe-fab w-14 h-14 rounded-full bg-zinc-100 text-zinc-900 flex items-center justify-center shadow-2xl hover:bg-white hover:scale-105 active:scale-95 transition-transform z-40"
      >
        <svg className="w-6 h-6 stroke-current" fill="none" strokeWidth="2.5" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
        </svg>
      </button>

      {/* ============================================================ */}
      {/* 1. MODAL DE TRANSACCIÓN REFINADO (Más espacioso y táctil)     */}
      {/* ============================================================ */}
      {isModalOpen && activeProduct && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center safe-sheet-overlay">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-sm transition-opacity"
            onClick={handleCloseModal}
          />

          <div className="relative w-full max-w-lg bg-zinc-900 border-t sm:border border-zinc-800 rounded-t-3xl sm:rounded-3xl p-7 sm:p-9 safe-sheet shadow-2xl z-10 animate-in slide-in-from-bottom sm:zoom-in-95 duration-200">
            {/* Tirador móvil */}
            <div className="w-12 h-1.5 bg-zinc-700/60 rounded-full mx-auto mb-5 sm:hidden" />

            {/* Badge de tipo */}
            <div className="flex justify-center mb-4">
              <span
                className={`text-xs font-semibold px-4 py-1.5 rounded-full border tracking-wide uppercase ${
                  transactionType === 'in'
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                    : 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                }`}
              >
                {transactionType === 'in' ? 'Registrar Entrada' : 'Registrar Venta'}
              </span>
            </div>

            {/* Encabezado del producto */}
            <div className="flex flex-col items-center text-center mb-6">
              <div className="w-16 h-16 rounded-2xl overflow-hidden bg-zinc-800 border border-zinc-700/70 mb-3 flex items-center justify-center relative shadow-md">
                {activeProduct.image_url && activeProduct.image_url.trim() !== '' ? (
                  <img
                    src={activeProduct.image_url}
                    alt={activeProduct.name}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-zinc-800 to-zinc-900">
                    <span className="text-xs font-bold text-zinc-300 uppercase">
                      {getInitials(activeProduct.name)}
                    </span>
                  </div>
                )}
              </div>
              <h2 className="text-2xl font-bold text-zinc-100">{activeProduct.name}</h2>
              <p className="text-xs text-zinc-400 mt-1">
                {currentLocation?.name} ·{' '}
                <span className={activeStock === 0 ? 'text-rose-400 font-medium' : 'text-zinc-300'}>
                  {activeStock} disponibles
                </span>
              </p>
            </div>

            {/* Selector de Cantidad Táctil Ampliado */}
            <div className="flex items-center justify-between bg-zinc-950/80 border border-zinc-800 rounded-2xl p-2.5 max-w-[270px] mx-auto shadow-inner">
              <button
                type="button"
                onClick={() => changeQuantity(Math.max(1, quantity - 1))}
                className="w-14 h-14 sm:w-16 sm:h-16 flex items-center justify-center rounded-xl bg-zinc-800/90 text-zinc-100 hover:bg-zinc-700 active:scale-90 transition text-2xl font-bold select-none"
              >
                −
              </button>

              <input
                type="text"
                inputMode="numeric"
                min="1"
                value={quantity}
                onChange={(e) => changeQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                className="w-24 bg-transparent text-center text-3xl sm:text-4xl font-extrabold text-zinc-100 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />

              <button
                type="button"
                onClick={() => changeQuantity(quantity + 1)}
                className="w-14 h-14 sm:w-16 sm:h-16 flex items-center justify-center rounded-xl bg-zinc-800/90 text-zinc-100 hover:bg-zinc-700 active:scale-90 transition text-2xl font-bold select-none"
              >
                +
              </button>
            </div>

            {/* Campo Financiero con Espaciado Generoso */}
            <div className="my-7 sm:my-8 max-w-sm mx-auto w-full">
              <label className="block text-xs font-semibold text-zinc-400 mb-2.5 text-center uppercase tracking-wider">
                {transactionType === 'in'
                  ? 'Costo de compra total'
                  : 'Precio de venta total'}
              </label>
              <div className="relative flex items-center">
                <span className="absolute left-4 text-zinc-500 font-bold text-base pointer-events-none">
                  $
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  placeholder={
                    transactionType === 'in'
                      ? 'Costo de compra total'
                      : 'Precio de venta total'
                  }
                  value={transactionAmount}
                  onChange={(e) => {
                    setAmountEdited(true);
                    setTransactionAmount(e.target.value);
                  }}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl py-3.5 pl-9 pr-4 text-center text-base font-semibold text-zinc-100 placeholder-zinc-600 focus:outline-none focus:ring-2 focus:ring-zinc-700 transition [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none shadow-sm"
                />
              </div>
            </div>

            {/* Botones de Acción */}
            <div className="space-y-3 pt-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleConfirmTransaction}
                className={`w-full py-4 rounded-xl text-white font-bold text-sm tracking-wide shadow-lg active:scale-[0.98] transition-all disabled:opacity-50 ${
                  transactionType === 'in'
                    ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-950/40'
                    : 'bg-rose-600 hover:bg-rose-500 shadow-rose-950/40'
                }`}
              >
                {isSubmitting
                  ? 'Guardando...'
                  : transactionType === 'in'
                  ? 'Confirmar Entrada'
                  : 'Confirmar Venta'}
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleCloseModal}
                className="w-full py-2.5 text-center text-sm font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* 2. MODAL DE DETALLES DEL PERFUME REFINADO (Espacioso + CRUD) */}
      {/* ============================================================ */}
      {selectedProductDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center safe-overlay">
          <div
            className="fixed inset-0 bg-black/80 backdrop-blur-md transition-opacity"
            onClick={() => !isUploadingImage && !isDeleting && setSelectedProductDetail(null)}
          />

          <div className="relative w-full max-w-xl bg-zinc-900 border border-zinc-800 rounded-3xl p-7 sm:p-9 shadow-2xl z-10 animate-in fade-in zoom-in-95 duration-200 safe-modal overflow-y-auto">
            {/* Header del Modal */}
            <div className="flex items-center justify-between mb-5">
              <span className="text-xs font-semibold px-3 py-1 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700/60 uppercase tracking-wider">
                Detalles del producto
              </span>
              <button
                type="button"
                onClick={() => setSelectedProductDetail(null)}
                className="w-8 h-8 rounded-full bg-zinc-800 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700 flex items-center justify-center transition text-sm"
              >
                ✕
              </button>
            </div>

            {/* Gran Contenedor de Foto con 'Aire' y Botón Flotante Sutil */}
            <div className="relative w-full max-w-sm mx-auto aspect-square rounded-3xl overflow-hidden bg-zinc-950 border border-zinc-800 flex items-center justify-center mb-7 group shadow-2xl">
              {selectedProductDetail.image_url ? (
                <img
                  src={selectedProductDetail.image_url}
                  alt={selectedProductDetail.name}
                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-b from-zinc-900/60 via-zinc-950 to-zinc-950">
                  <svg className="w-16 h-16 text-zinc-600 mb-3 stroke-current" fill="none" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="1.25"
                      d="M10 3h4m-2 0v3m-4 3h8a2 2 0 012 2v8a3 3 0 01-3 3H9a3 3 0 01-3-3v-8a2 2 0 012-2z"
                    />
                  </svg>
                  <span className="text-2xl font-black tracking-widest text-zinc-400 uppercase">
                    {getInitials(selectedProductDetail.name)}
                  </span>
                  <span className="text-xs text-zinc-600 mt-1">Sin fotografía cargada</span>
                </div>
              )}

              {/* Botones flotantes en la esquina inferior derecha */}
              <div className="absolute bottom-4 right-4 z-20 flex gap-2">
                {selectedProductDetail.image_url && (
                  <button
                    type="button"
                    disabled={isUploadingImage || isLoadingCrop}
                    onClick={() => openCropForCurrent(selectedProductDetail.image_url!)}
                    className="inline-flex items-center py-2 px-3.5 rounded-xl bg-zinc-900/85 hover:bg-zinc-800 text-zinc-200 border border-zinc-700/70 text-xs font-semibold shadow-xl backdrop-blur-md transition-all active:scale-95 disabled:opacity-50"
                  >
                    {isLoadingCrop ? 'Abriendo...' : 'Ajustar'}
                  </button>
                )}
                <label className="inline-flex items-center gap-2 py-2 px-3.5 rounded-xl bg-zinc-900/85 hover:bg-zinc-800 text-zinc-200 border border-zinc-700/70 text-xs font-semibold cursor-pointer shadow-xl backdrop-blur-md transition-all active:scale-95 disabled:opacity-50">
                  <svg className="w-4 h-4 text-zinc-300 stroke-current" fill="none" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"
                    />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                  <span>
                    {isUploadingImage
                      ? 'Subiendo...'
                      : selectedProductDetail.image_url
                      ? 'Cambiar foto'
                      : 'Subir foto'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    disabled={isUploadingImage}
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) {
                        setCropJob({ source: file, target: 'detail' });
                      }
                    }}
                  />
                </label>
              </div>
            </div>

            {/* Sección de Información o Modo Edición */}
            <div className="space-y-6 mb-7">
              {isEditingInfo ? (
                /* Formulario de Edición de Nombre y Marca */
                <div className="p-4 bg-zinc-950/80 border border-zinc-800 rounded-2xl space-y-3.5 animate-in fade-in duration-150">
                  <h4 className="text-xs font-bold text-zinc-300 uppercase tracking-wider">
                    Editar información
                  </h4>
                  <KindPicker value={editKind} onChange={setEditKind} />
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Nombre</label>
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3.5 py-2.5 text-zinc-100 text-sm focus:outline-none focus:ring-2 focus:ring-zinc-600"
                    />
                  </div>
                  <BrandSelect
                    label="Marca"
                    brands={brands}
                    value={editBrandId}
                    onChange={setEditBrandId}
                    onBrandCreated={addBrand}
                    className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                  />
                  {editKind === 'perfume' && (
                  <>
                  <div>
                    <label htmlFor="editSize-select" className="block text-xs font-semibold text-zinc-300 mb-1.5">Contenido (ml)</label>
                    <select
                      id="editSize-select"
                      value={editSize}
                      onChange={(e) => setEditSize(Number(e.target.value))}
                      className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                    >
                      {sizeOptions(editSize).map((ml) => (
                        <option key={ml} value={ml}>
                          {ml} ml
                        </option>
                      ))}
                    </select>
                  </div>
                  <GenderPicker value={editGender} onChange={setEditGender} />
                  </>
                  )}

                  <div>
                    <label htmlFor="editMinStock-input" className="block text-xs font-semibold text-zinc-300 mb-1.5">Avisar cuando queden (opcional)</label>
                    <input
                      id="editMinStock-input"
                      type="text"
                      inputMode="numeric"
                      min="0"
                      max="9999"
                      step="1"
                      placeholder="Ej. 2 — aparecerá en «Por pedir»"
                      value={editMinStock}
                      onChange={(e) => setEditMinStock(e.target.value)}
                      className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                    />
                  </div>
                  <div>
                    <label htmlFor="editBarcode-input" className="block text-xs font-semibold text-zinc-300 mb-1.5">Código de barras (opcional)</label>
                    <div className="flex gap-2">
                      <input
                        id="editBarcode-input"
                        inputMode="numeric"
                        placeholder="Escanea o escribe"
                        value={editBarcode}
                        onChange={(e) => setEditBarcode(e.target.value)}
                        className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700 min-w-0"
                      />
                      <button
                        type="button"
                        onClick={() => setBarcodeTarget('editBarcode')}
                        className="px-4 rounded-xl bg-zinc-800 text-zinc-100 text-sm font-semibold shrink-0"
                      >
                        Escanear
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Notas</label>
                    <input
                      type="text"
                      value={editBrand}
                      onChange={(e) => setEditBrand(e.target.value)}
                      className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3.5 py-2.5 text-zinc-100 text-sm focus:outline-none focus:ring-2 focus:ring-zinc-600"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block text-xs font-semibold text-zinc-300">
                      Costo por unidad
                      <input
                        type="text"
                        inputMode="decimal"
                        min="0"
                        step="0.01"
                        required
                        placeholder="0.00"
                        value={editCost}
                        onChange={(e) => setEditCost(e.target.value)}
                        className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-zinc-300">
                      Precio de venta
                      <input
                        type="text"
                        inputMode="decimal"
                        min="0"
                        step="0.01"
                        required
                        placeholder="0.00"
                        value={editPrice}
                        onChange={(e) => setEditPrice(e.target.value)}
                        className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                      />
                    </label>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={handleSaveProductEdit}
                      className="py-2 px-4 rounded-xl text-xs font-bold bg-zinc-100 text-zinc-950 hover:bg-white active:scale-95 transition"
                    >
                      {isSubmitting ? 'Guardando...' : 'Guardar Cambios'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditingInfo(false)}
                      className="py-2 px-3 text-xs text-zinc-400 hover:text-zinc-200 transition"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                /* Vista de Información Normal con Espaciado Generoso */
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-2xl sm:text-3xl font-extrabold text-zinc-100 tracking-tight leading-tight">
                      {selectedProductDetail.name}
                    </h3>
                    <p className="text-sm sm:text-base text-zinc-400 mt-1 font-medium">
                      {productSubtitle(selectedProductDetail, brandName(selectedProductDetail.brand_id))}
                      {selectedProductDetail.description ? ` · ${selectedProductDetail.description}` : ''}
                    </p>
                    <p className="text-sm text-zinc-300 mt-2">
                      {selectedProductDetail.unit_cost == null || selectedProductDetail.unit_price == null
                        ? 'Sin precios: pulsa Editar para agregarlos'
                        : `Costo ${formatMoney(Number(selectedProductDetail.unit_cost))} · Venta ${formatMoney(Number(selectedProductDetail.unit_price))}`}
                    </p>
                  </div>

                  <div className="flex flex-col gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setEditName(selectedProductDetail.name);
                      setEditBrand(selectedProductDetail.description || '');
                      setEditBrandId(selectedProductDetail.brand_id ?? '');
                      setEditBarcode(selectedProductDetail.barcode ?? '');
                      setEditSize(selectedProductDetail.size_ml ?? DEFAULT_SIZE_ML);
                      setEditKind(kindOf(selectedProductDetail));
                      setEditGender(selectedProductDetail.gender ?? '');
                      setEditMinStock(selectedProductDetail.min_stock == null ? '' : String(selectedProductDetail.min_stock));
                      setEditCost(String(selectedProductDetail.unit_cost ?? ''));
                      setEditPrice(String(selectedProductDetail.unit_price ?? ''));
                      setIsEditingInfo(true);
                    }}
                    className="inline-flex items-center gap-1.5 py-2 px-3 rounded-xl bg-zinc-800/80 hover:bg-zinc-800 text-zinc-300 text-xs font-semibold border border-zinc-700/60 active:scale-95 transition shrink-0"
                  >
                    <svg className="w-3.5 h-3.5 stroke-current" fill="none" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                        d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                      />
                    </svg>
                    Editar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const p = selectedProductDetail;
                      setSelectedProductDetail(null);
                      openNewProduct(p);
                    }}
                    className="inline-flex items-center gap-1.5 py-2 px-3 rounded-xl bg-zinc-800/80 hover:bg-zinc-800 text-zinc-300 text-xs font-semibold border border-zinc-700/60 active:scale-95 transition shrink-0"
                  >
                    <svg className="w-3.5 h-3.5 stroke-current" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 8h10a2 2 0 012 2v10a2 2 0 01-2 2H10a2 2 0 01-2-2V8zM16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" />
                    </svg>
                    Duplicar
                  </button>
                  </div>
                </div>
              )}

              {/* Sección de Stock en la Ubicación */}
              <div className="p-4 bg-zinc-950/70 border border-zinc-800/80 rounded-2xl flex items-center justify-between shadow-sm">
                <div>
                  <span className="text-xs text-zinc-400 block">Stock disponible en:</span>
                  <span className="text-sm font-semibold text-zinc-200">
                    {currentLocation?.name || 'Ubicación actual'}
                  </span>
                </div>
                <div className="text-right">
                  <span
                    className={`text-lg font-black ${
                      getProductStock(selectedProductDetail.id) === 0
                        ? 'text-rose-400'
                        : 'text-zinc-100'
                    }`}
                  >
                    {getProductStock(selectedProductDetail.id)}{' '}
                    <span className="text-xs font-medium text-zinc-400">
                      {getProductStock(selectedProductDetail.id) === 0 ? 'Agotado' : 'unidades'}
                    </span>
                  </span>
                </div>
              </div>
            </div>

            {/* Stock por ubicación, aviso de mínimo y traspasos */}
            {(locations.length > 1 || selectedProductDetail.min_stock != null) && (
              <div className="mb-4 p-4 bg-zinc-950/70 border border-zinc-800/80 rounded-2xl">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-zinc-400">
                    Total {totalStock(selectedProductDetail.id)}
                    {selectedProductDetail.min_stock != null ? ` · aviso al llegar a ${selectedProductDetail.min_stock}` : ''}
                  </span>
                  {needsRestock(selectedProductDetail, totalStock(selectedProductDetail.id)) && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 text-[10px] font-bold uppercase tracking-wide">
                      Por pedir
                    </span>
                  )}
                </div>
                {locations.length > 1 && (
                  <>
                    <ul className="mt-3 space-y-1.5">
                      {locations.map((l) => (
                        <li key={l.id} className="flex items-center justify-between gap-3 text-sm">
                          <span className="text-zinc-300 break-words">{l.name}</span>
                          <span className="font-semibold text-zinc-100">{stockAt(selectedProductDetail.id, l.id)}</span>
                        </li>
                      ))}
                    </ul>
                    {!transfer ? (
                      <button
                        type="button"
                        disabled={totalStock(selectedProductDetail.id) === 0}
                        onClick={() => openTransfer(selectedProductDetail.id)}
                        className="mt-3 w-full py-2.5 rounded-xl text-sm font-semibold bg-zinc-800/80 text-zinc-200 border border-zinc-700/60 hover:bg-zinc-800 disabled:opacity-40 transition"
                      >
                        ⇄ Traspasar a otra ubicación
                      </button>
                    ) : (
                      <form onSubmit={submitTransfer} className="mt-3 pt-3 border-t border-zinc-800 space-y-3">
                        <div className="grid grid-cols-2 gap-3">
                          <label className="text-xs font-semibold text-zinc-300">
                            Desde
                            <select
                              value={transfer.from}
                              onChange={(e) => {
                                const from = e.target.value;
                                setTransfer((t) =>
                                  t
                                    ? {
                                        ...t,
                                        from,
                                        to:
                                          t.to === from
                                            ? String(locations.find((l) => String(l.id) !== from)?.id ?? t.to)
                                            : t.to,
                                      }
                                    : t
                                );
                              }}
                              className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-zinc-100 text-base"
                            >
                              {locations
                                .filter((l) => stockAt(selectedProductDetail.id, l.id) > 0)
                                .map((l) => (
                                  <option key={l.id} value={String(l.id)}>
                                    {l.name} ({stockAt(selectedProductDetail.id, l.id)})
                                  </option>
                                ))}
                            </select>
                          </label>
                          <label className="text-xs font-semibold text-zinc-300">
                            Hacia
                            <select
                              value={transfer.to}
                              onChange={(e) => setTransfer((t) => (t ? { ...t, to: e.target.value } : t))}
                              className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-zinc-100 text-base"
                            >
                              {locations
                                .filter((l) => String(l.id) !== transfer.from)
                                .map((l) => (
                                  <option key={l.id} value={String(l.id)}>
                                    {l.name}
                                  </option>
                                ))}
                            </select>
                          </label>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <label className="text-xs font-semibold text-zinc-300">
                            Unidades
                            <input
                              type="text"
                              inputMode="numeric"
                              min="1"
                              max={stockAt(selectedProductDetail.id, transfer.from)}
                              step="1"
                              required
                              value={transfer.qty}
                              onChange={(e) => setTransfer((t) => (t ? { ...t, qty: e.target.value } : t))}
                              className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-zinc-100 text-base"
                            />
                          </label>
                          <label className="text-xs font-semibold text-zinc-300">
                            Nota (opcional)
                            <input
                              maxLength={200}
                              value={transfer.note}
                              onChange={(e) => setTransfer((t) => (t ? { ...t, note: e.target.value } : t))}
                              className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-zinc-100 text-base"
                            />
                          </label>
                        </div>
                        {transferError && (
                          <p role="alert" className="text-sm text-rose-400">
                            {transferError}
                          </p>
                        )}
                        <div className="flex gap-2">
                          <button
                            type="submit"
                            disabled={isTransferring}
                            className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-zinc-100 text-zinc-950 disabled:opacity-50"
                          >
                            {isTransferring ? 'Moviendo...' : 'Traspasar'}
                          </button>
                          <button
                            type="button"
                            disabled={isTransferring}
                            onClick={() => setTransfer(null)}
                            className="px-4 py-2.5 rounded-xl text-sm text-zinc-400"
                          >
                            Cancelar
                          </button>
                        </div>
                      </form>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Acciones Rápidas (+ Añadir Stock y − Registrar Venta) */}
            <div className="grid grid-cols-2 gap-3 mb-4">
              <button
                type="button"
                onClick={() => {
                  const p = selectedProductDetail;
                  setSelectedProductDetail(null);
                  handleOpenTransaction(p, 'in');
                }}
                className="py-3.5 px-4 rounded-xl text-sm font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500/20 active:scale-95 transition-all text-center shadow-sm"
              >
                + Añadir Stock
              </button>
              <button
                type="button"
                onClick={() => {
                  const p = selectedProductDetail;
                  setSelectedProductDetail(null);
                  handleOpenTransaction(p, 'out');
                }}
                className="py-3.5 px-4 rounded-xl text-sm font-bold bg-rose-500/10 text-rose-400 border border-rose-500/20 hover:bg-rose-500/20 active:scale-95 transition-all text-center shadow-sm"
              >
                − Registrar Venta
              </button>
            </div>

            <Link
              href={`/history?product=${encodeURIComponent(selectedProductDetail.id)}`}
              className="mb-4 flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl text-sm font-semibold bg-zinc-950/70 text-zinc-300 border border-zinc-800 hover:bg-zinc-900 transition"
            >
              <span>Ver historial de este producto</span>
              <span className="text-zinc-500">›</span>
            </Link>

            {/* Quitar unidades sin venderlas (errores, mermas, regalos) */}
            <div className="mb-4">
              {!removal ? (
                <button
                  type="button"
                  disabled={totalStock(selectedProductDetail.id) === 0}
                  onClick={() => openRemoval(selectedProductDetail.id)}
                  className="w-full py-2.5 rounded-xl text-sm font-semibold bg-zinc-950/70 text-zinc-300 border border-zinc-800 hover:bg-zinc-900 disabled:opacity-40 transition"
                >
                  Quitar sin vender
                </button>
              ) : (
                <form onSubmit={submitRemoval} className="p-4 bg-zinc-950/70 border border-zinc-800/80 rounded-2xl space-y-3">
                  <div>
                    <h4 className="text-sm font-bold text-zinc-100">Quitar sin vender</h4>
                    <p className="text-xs text-zinc-500 mt-0.5">No cuenta como venta. Queda registrado en Negocio.</p>
                  </div>
                  <label className="block text-xs font-semibold text-zinc-300">
                    Motivo
                    <select
                      required
                      value={removal.reason}
                      onChange={(e) => setRemoval((r) => (r ? { ...r, reason: e.target.value as AdjustmentReason } : r))}
                      className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-zinc-100 text-base"
                    >
                      <option value="" disabled>
                        Elige el motivo
                      </option>
                      {ADJUSTMENT_REASONS.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {removal.reason === 'error' && (
                    <p className="text-xs text-zinc-400">
                      Se quitan como si nunca hubieran entrado: su costo deja de contar en tus finanzas.
                    </p>
                  )}
                  {removal.reason !== '' && removal.reason !== 'error' && (
                    <p className="text-xs text-zinc-400">Su costo se cuenta como pérdida en Negocio.</p>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <label className="text-xs font-semibold text-zinc-300">
                      Desde
                      <select
                        value={removal.location}
                        onChange={(e) => setRemoval((r) => (r ? { ...r, location: e.target.value } : r))}
                        className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-zinc-100 text-base"
                      >
                        {locations
                          .filter((l) => stockAt(selectedProductDetail.id, l.id) > 0)
                          .map((l) => (
                            <option key={l.id} value={String(l.id)}>
                              {l.name} ({stockAt(selectedProductDetail.id, l.id)})
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="text-xs font-semibold text-zinc-300">
                      Unidades
                      <input
                        type="text"
                        inputMode="numeric"
                        min="1"
                        max={stockAt(selectedProductDetail.id, removal.location)}
                        step="1"
                        required
                        value={removal.qty}
                        onChange={(e) => setRemoval((r) => (r ? { ...r, qty: e.target.value } : r))}
                        className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-zinc-100 text-base"
                      />
                    </label>
                  </div>
                  <label className="block text-xs font-semibold text-zinc-300">
                    Nota (opcional)
                    <input
                      maxLength={200}
                      value={removal.note}
                      onChange={(e) => setRemoval((r) => (r ? { ...r, note: e.target.value } : r))}
                      className="mt-1.5 w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-zinc-100 text-base"
                    />
                  </label>
                  {removalError && (
                    <p role="alert" className="text-sm text-rose-400">
                      {removalError}
                    </p>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={isRemoving}
                      className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-zinc-100 text-zinc-950 disabled:opacity-50"
                    >
                      {isRemoving ? 'Quitando...' : `Quitar ${Number(removal.qty) > 0 ? removal.qty : ''}`.trim()}
                    </button>
                    <button
                      type="button"
                      disabled={isRemoving}
                      onClick={() => setRemoval(null)}
                      className="px-4 py-2.5 rounded-xl text-sm text-zinc-400"
                    >
                      Cancelar
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Zona de Peligro: Eliminar Producto (Doble Confirmación) */}
            <div className="pt-3 border-t border-zinc-800/80">
              {isConfirmingDelete ? (
                <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-2xl text-center space-y-3 animate-in fade-in duration-150">
                  <p className="text-xs font-semibold text-rose-300">
                    ¿Quitar este perfume del catálogo? Su historial de ventas se conserva en Finanzas.
                  </p>
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => handleArchiveProduct(selectedProductDetail.id)}
                      className="py-2 px-4 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white shadow-lg active:scale-95 transition"
                    >
                      {isDeleting ? 'Quitando...' : 'Sí, quitar del catálogo'}
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => setIsConfirmingDelete(false)}
                      className="py-2 px-3 text-xs text-zinc-400 hover:text-zinc-200 transition"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setIsConfirmingDelete(true)}
                  className="w-full py-2.5 text-center text-xs font-semibold text-zinc-500 hover:text-rose-400 transition-colors flex items-center justify-center gap-1.5"
                >
                  <svg className="w-3.5 h-3.5 stroke-current" fill="none" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                    />
                  </svg>
                  Quitar este perfume del catálogo
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* 3. MODAL CENTRADO: NUEVO PRODUCTO (FAB)                      */}
      {/* ============================================================ */}
      {isNewProductModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center safe-overlay">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-sm transition-opacity"
            onClick={() => !isSubmitting && setIsNewProductModalOpen(false)}
          />

          <div className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-7 shadow-2xl z-10 animate-in fade-in zoom-in-95 duration-200 safe-modal overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h2 className="text-xl font-bold text-zinc-100">{duplicateOf ? 'Duplicar producto' : 'Nuevo Producto'}</h2>
                <p className="text-xs text-zinc-400 mt-0.5 break-words">
                  {duplicateOf
                    ? `Copia de ${duplicateOf.name}: cambia el nombre y la foto`
                    : 'Registra un nuevo artículo en tu catálogo'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsNewProductModalOpen(false)}
                className="w-8 h-8 rounded-full bg-zinc-800/80 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 flex items-center justify-center transition text-sm"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAddProduct} className="space-y-4">
              <KindPicker value={newProductKind} onChange={setNewProductKind} />
              <div>
                <label className="block text-xs font-semibold text-zinc-300 mb-1.5">Nombre *</label>
                <input
                  type="text"
                  required
                  ref={newProductNameRef}
                  placeholder={
                    newProductKind === 'perfume'
                      ? 'Ej. Club de Nuit Intense Man'
                      : newProductKind === 'tecnologia'
                      ? 'Ej. Echo Pop'
                      : 'Ej. Estuche de regalo'
                  }
                  value={newProductName}
                  onChange={(e) => setNewProductName(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-sm focus:outline-none focus:ring-2 focus:ring-zinc-700 transition"
                />
              </div>

              <BrandSelect
                label="Marca"
                brands={brands}
                value={newProductBrandId}
                onChange={setNewProductBrandId}
                onBrandCreated={addBrand}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
              />

              {newProductKind === 'perfume' && (
              <>
              <div>
                <label htmlFor="newProductSize-select" className="block text-xs font-semibold text-zinc-300 mb-1.5">Contenido (ml)</label>
                <select
                  id="newProductSize-select"
                  value={newProductSize}
                  onChange={(e) => setNewProductSize(Number(e.target.value))}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                >
                  {sizeOptions(newProductSize).map((ml) => (
                    <option key={ml} value={ml}>
                      {ml} ml
                    </option>
                  ))}
                </select>
              </div>
              <GenderPicker value={newProductGender} onChange={setNewProductGender} />
              </>
              )}

              <div>
                <label htmlFor="newProductMinStock-input" className="block text-xs font-semibold text-zinc-300 mb-1.5">Avisar cuando queden (opcional)</label>
                <input
                  id="newProductMinStock-input"
                  type="text"
                  inputMode="numeric"
                  min="0"
                  max="9999"
                  step="1"
                  placeholder="Ej. 2 — aparecerá en «Por pedir»"
                  value={newProductMinStock}
                  onChange={(e) => setNewProductMinStock(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                />
              </div>

              <div>
                <label htmlFor="newProductBarcode-input" className="block text-xs font-semibold text-zinc-300 mb-1.5">Código de barras (opcional)</label>
                <div className="flex gap-2">
                  <input
                    id="newProductBarcode-input"
                    inputMode="numeric"
                    placeholder="Escanea o escribe"
                    value={newProductBarcode}
                    onChange={(e) => setNewProductBarcode(e.target.value)}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700 min-w-0"
                  />
                  <button
                    type="button"
                    onClick={() => setBarcodeTarget('newProductBarcode')}
                    className="px-4 rounded-xl bg-zinc-800 text-zinc-100 text-sm font-semibold shrink-0"
                  >
                    Escanear
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-300 mb-1.5">Notas (opcional)</label>
                <input
                  type="text"
                  placeholder={newProductKind === 'perfume' ? 'Ej. Amaderado especiado' : 'Ej. Color negro, 5.ª generación'}
                  value={newProductBrandDesc}
                  onChange={(e) => setNewProductBrandDesc(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-sm focus:outline-none focus:ring-2 focus:ring-zinc-700 transition"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                  Foto del Producto (Opcional)
                </label>
                <div className="flex items-center gap-3">
                  <div className="w-14 h-14 rounded-xl overflow-hidden bg-zinc-950 border border-zinc-800 flex items-center justify-center shrink-0">
                    {newProductPreview ? (
                      <img
                        src={newProductPreview}
                        alt="Preview"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className="text-xs font-bold text-zinc-500 uppercase">
                        {newProductName.trim() ? getInitials(newProductName) : 'PF'}
                      </span>
                    )}
                  </div>

                  <label className="cursor-pointer inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-xs font-medium bg-zinc-800 text-zinc-200 border border-zinc-700/60 hover:bg-zinc-700 hover:text-white transition shadow-sm">
                    <span>{newProductFile ? 'Cambiar imagen' : 'Seleccionar foto'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) {
                          setNewProductSource(file);
                          setCropJob({ source: file, target: 'new' });
                        }
                      }}
                    />
                  </label>

                  {newProductSource && (
                    <button
                      type="button"
                      onClick={() => setCropJob({ source: newProductSource, target: 'new' })}
                      className="text-xs text-zinc-300 hover:text-white transition"
                    >
                      Ajustar
                    </button>
                  )}

                  {newProductFile && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewProductFile(null);
                        setNewProductPreview(null);
                        setNewProductSource(null);
                      }}
                      className="text-xs text-rose-400 hover:text-rose-300 transition"
                    >
                      Quitar
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-300 mb-1.5">Ubicación Inicial *</label>
                <div className="relative">
                  <select
                    value={newProductLocationId}
                    onChange={(e) => setNewProductLocationId(e.target.value)}
                    required
                    disabled={locations.length === 0}
                    className="w-full appearance-none bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 pr-10 text-zinc-100 text-sm focus:outline-none focus:ring-2 focus:ring-zinc-700 transition cursor-pointer disabled:opacity-50"
                  >
                    {locations.map((loc) => (
                      <option key={loc.id} value={loc.id} className="bg-zinc-900 text-zinc-200">
                        {loc.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-semibold text-zinc-300">
                  Costo por unidad
                  <input
                    type="text"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    required
                    placeholder="0.00"
                    value={newProductCost}
                    onChange={(e) => setNewProductCost(e.target.value)}
                    onFocus={() => newProductCost === '0' && setNewProductCost('')}
                    onBlur={() => newProductCost.trim() === '' && setNewProductCost('0')}
                    className="mt-1.5 w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                  />
                </label>
                <label className="block text-xs font-semibold text-zinc-300">
                  Precio de venta
                  <input
                    type="text"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    required
                    placeholder="0.00"
                    value={newProductPrice}
                    onChange={(e) => setNewProductPrice(e.target.value)}
                    onFocus={() => newProductPrice === '0' && setNewProductPrice('')}
                    onBlur={() => newProductPrice.trim() === '' && setNewProductPrice('0')}
                    className="mt-1.5 w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-base focus:outline-none focus:ring-2 focus:ring-zinc-700"
                  />
                </label>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-300 mb-1.5">Stock Inicial</label>
                <input
                  type="text"
                  inputMode="numeric"
                  min="0"
                  required
                  placeholder="0"
                  value={newProductStock}
                  onChange={(e) => setNewProductStock(Math.max(0, parseInt(e.target.value) || 0))}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-sm focus:outline-none focus:ring-2 focus:ring-zinc-700 transition [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
              </div>

              <div className="pt-3 space-y-2">
                <button
                  type="submit"
                  disabled={isSubmitting || locations.length === 0}
                  className="w-full py-3.5 rounded-xl bg-zinc-100 text-zinc-950 font-semibold hover:bg-white active:scale-[0.98] transition-all text-sm shadow-md disabled:opacity-50"
                >
                  {isSubmitting ? 'Guardando...' : 'Guardar Producto'}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setIsNewProductModalOpen(false)}
                  className="w-full py-2.5 text-center text-sm font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
                >
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* 4. MODAL: NUEVA UBICACIÓN                                    */}
      {/* ============================================================ */}
      {isLocationModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center safe-overlay">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-sm transition-opacity"
            onClick={() => !isCreatingLocation && setIsLocationModalOpen(false)}
          />

          <div className="relative w-full max-w-sm bg-zinc-900 border border-zinc-800 rounded-3xl p-6 sm:p-7 shadow-2xl z-10 animate-in fade-in zoom-in-95 duration-200 safe-modal overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h2 className="text-xl font-bold text-zinc-100">Nueva Ubicación</h2>
                <p className="text-xs text-zinc-400 mt-0.5">Añade un punto de venta o almacén</p>
              </div>
              <button
                type="button"
                onClick={() => setIsLocationModalOpen(false)}
                className="w-8 h-8 rounded-full bg-zinc-800/80 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 flex items-center justify-center transition text-sm"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateLocation} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-zinc-300 mb-1.5 uppercase tracking-wider">
                  Nombre de la Ubicación *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="Ej. Tienda Centro, Bodega 2, etc."
                  value={newLocationName}
                  onChange={(e) => setNewLocationName(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-zinc-100 placeholder-zinc-500 text-sm focus:outline-none focus:ring-2 focus:ring-zinc-700 transition"
                />
              </div>

              <div className="pt-2 space-y-2">
                <button
                  type="submit"
                  disabled={isCreatingLocation || !newLocationName.trim()}
                  className="w-full py-3.5 rounded-xl bg-zinc-100 text-zinc-950 font-semibold hover:bg-white active:scale-[0.98] transition-all text-sm shadow-md disabled:opacity-50"
                >
                  {isCreatingLocation ? 'Creando...' : 'Crear Ubicación'}
                </button>
                <button
                  type="button"
                  disabled={isCreatingLocation}
                  onClick={() => setIsLocationModalOpen(false)}
                  className="w-full py-2.5 text-center text-sm font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
                >
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
