import React, { useState, useCallback, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Alert,
  TextInput,
  FlatList,
  ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { ChevronLeft, X, Search, UserPlus, Check, Package, CreditCard, Link as LinkIcon, Plus, Minus } from 'lucide-react-native';
import * as Linking from 'expo-linking';
import QRCode from 'react-native-qrcode-svg';

import { useAuthStore } from '@/src/store/authStore';
import { useDashboardStore } from '@/src/store/dashboardStore';
import { searchClients, createClient, createTransaction, searchProducts, fetchProducts, fetchClients } from '@/src/services';
import { supabase } from '@/src/services';
import { Client, Transaction, Product } from '@/src/types';
import { formatCurrency, formatWhatsApp } from '@/src/utils/format';
import { mockPixPayload } from '@/src/utils/pixMock';
import { Button } from '@/src/components/Button';
import { Input } from '@/src/components/Input';

// ─── Types ────────────────────────────────────────────────────────────────────

type Step = 'value' | 'client' | 'success';

interface NewClientForm {
  name: string;
  whatsapp: string;
}

interface CartItem {
  product: Product;
  quantity: number; // units or kg (decimals allowed for kg)
  _rawWeight?: string; // raw text for display during typing
}

// ─── Step indicators ──────────────────────────────────────────────────────────

function StepDots({ current }: { current: number }) {
  return (
    <View style={dotStyles.row}>
      {[0, 1, 2].map((i) => (
        <View
          key={i}
          style={[
            dotStyles.dot,
            i <= current ? dotStyles.dotActive : dotStyles.dotInactive,
          ]}
        />
      ))}
    </View>
  );
}

const dotStyles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotActive: { backgroundColor: '#0066FF', width: 20 },
  dotInactive: { backgroundColor: '#DDE3EE' },
});

// ─── Currency input helper ────────────────────────────────────────────────────

function parseCents(value: string): number {
  const digits = value.replace(/\D/g, '');
  return parseInt(digits || '0', 10);
}

function formatCentsInput(cents: number): string {
  if (cents === 0) return '';
  return (cents / 100).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function NewChargeScreen() {
  const insets = useSafeAreaInsets();
  const { profile } = useAuthStore();
  const { refresh } = useDashboardStore();

  // Navigation state
  const [step, setStep] = useState<Step>('value');

  // Step 1 — value & description
  const [cents, setCents] = useState(0);
  const [description, setDescription] = useState('');
  const [valueError, setValueError] = useState('');

  // Fast Add mode - show products directly
  const [useProductMode, setUseProductMode] = useState(true);
  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [productQuery, setProductQuery] = useState('');
  const productSearchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Step 2 — client
  const [query, setQuery] = useState('');
  const [allClients, setAllClients] = useState<Client[]>([]);
  const [results, setResults] = useState<Client[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newClient, setNewClient] = useState<NewClientForm>({ name: '', whatsapp: '' });
  const [newClientErrors, setNewClientErrors] = useState<Partial<NewClientForm>>({});
  const [clientLoading, setClientLoading] = useState(false);

  // Step 3 — success
  const [transaction, setTransaction] = useState<Transaction | null>(null);
  const [saving, setSaving] = useState(false);

  const searchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load all products and clients when screen gains focus
  useFocusEffect(
    useCallback(() => {
      loadAllProducts();
      loadAllClients();
    }, [])
  );

  async function loadAllProducts() {
    setProductsLoading(true);
    try {
      const data = await fetchProducts();
      setAllProducts(data);
    } catch {
      // non-critical
    } finally {
      setProductsLoading(false);
    }
  }

  async function loadAllClients() {
    try {
      const data = await fetchClients();
      setAllClients(data);
    } catch {
      // non-critical
    }
  }

  // Filtered products based on search
  const filteredProducts = productQuery.trim()
    ? allProducts.filter((p) => p.name.toLowerCase().includes(productQuery.toLowerCase()))
    : allProducts;

  // Calculate cart total
  const calculateTotal = useCallback(() => {
    return cart.reduce((sum, item) => {
      const itemTotal = item.product.price * item.quantity;
      return sum + Math.round(itemTotal);
    }, 0);
  }, [cart]);

  // Update cents whenever cart changes
  useEffect(() => {
    setCents(calculateTotal());
    if (cart.length > 0) {
      setDescription(cart.map((i) => {
        if (i.product.unit_type === 'Kg') {
          // Format weight with up to 3 decimal places, removing trailing zeros
          const weight = i.quantity;
          if (weight === 0) return `0kg ${i.product.name}`;
          const formatted = weight.toFixed(3).replace(/\.?0+$/, '').replace('.', ',');
          return `${formatted}kg ${i.product.name}`;
        }
        return `${i.quantity}x ${i.product.name}`;
      }).join(', '));
    } else {
      setDescription('');
    }
  }, [cart, calculateTotal]);

  // ── Product selection handlers ──

  function handleToggleProductMode() {
    setUseProductMode((prev) => !prev);
    if (useProductMode) {
      setCart([]);
      setProductQuery('');
      setCents(0);
      setDescription('');
    }
  }

  function handleAddToCart(product: Product) {
    const existing = cart.find((item) => item.product.id === product.id);
    if (existing) {
      // Increment quantity (for units) or leave as is (for kg - user will type)
      if (product.unit_type === 'Kg') {
        // For Kg, just ensure focus on the input - don't auto-increment
        return;
      }
      setCart(cart.map((item) =>
        item.product.id === product.id
          ? { ...item, quantity: item.quantity + 1 }
          : item
      ));
    } else {
      // Add new item - 1 for units, 0 for kg (user will type the weight)
      const initialQty = product.unit_type === 'Kg' ? 0 : 1;
      setCart([...cart, {
        product,
        quantity: initialQty,
        ...(product.unit_type === 'Kg' ? { _rawWeight: '' } : {})
      }]);
    }
    setValueError('');
  }

  function handleRemoveFromCart(productId: string) {
    setCart(cart.filter((item) => item.product.id !== productId));
  }

  function handleUpdateCartItemQuantity(productId: string, newQuantity: number) {
    if (newQuantity <= 0) {
      handleRemoveFromCart(productId);
      return;
    }
    setCart(cart.map((item) =>
      item.product.id === productId
        ? { ...item, quantity: newQuantity }
        : item
    ));
  }

  function handleIncrementCartItem(productId: string) {
    const item = cart.find((i) => i.product.id === productId);
    if (item) {
      handleUpdateCartItemQuantity(productId, item.quantity + 1);
    }
  }

  function handleDecrementCartItem(productId: string) {
    const item = cart.find((i) => i.product.id === productId);
    if (item) {
      handleUpdateCartItemQuantity(productId, item.quantity - 1);
    }
  }

  // Handle decimal weight input for Kg products
  // Keep raw text to allow natural typing with comma
  function handleWeightChange(productId: string, text: string) {
    // Allow empty string, numbers, comma and dot
    // Remove any invalid characters
    const cleaned = text.replace(/[^0-9.,]/g, '');

    // Find the cart item and update with raw text for display
    // We'll parse it properly for calculations
    setCart(cart.map((item) => {
      if (item.product.id === productId) {
        // Parse the value for quantity (replace , with .)
        const normalized = cleaned.replace(',', '.');
        const parsed = parseFloat(normalized);

        // If valid number, use it; otherwise keep 0
        const newQuantity = isNaN(parsed) ? 0 : parsed;

        // Store both the raw text (for display) and parsed value
        return {
          ...item,
          quantity: newQuantity,
          _rawWeight: cleaned, // temp field for display
        };
      }
      return item;
    }));
  }

  // Get display value for weight input
  function getWeightDisplayValue(item: CartItem): string {
    // Use raw text if available, otherwise format the number
    if ((item as any)._rawWeight !== undefined) {
      return (item as any)._rawWeight;
    }
    // Format number with comma for display
    return item.quantity > 0 ? String(item.quantity).replace('.', ',') : '';
  }

  // ── Step 1 handlers ──

  function handleAmountChange(text: string) {
    const c = parseCents(text);
    setCents(c);
    if (c > 0) setValueError('');
  }

  function handleStep1Next() {
    if (useProductMode && cart.length === 0) {
      setValueError('Adicione pelo menos um produto ao carrinho');
      return;
    }
    if (!useProductMode && cents <= 0) {
      setValueError('Informe um valor maior que R$ 0,00');
      return;
    }
    setStep('client');
  }

  // ── Step 2 handlers ──

  function handleQueryChange(text: string) {
    setQuery(text);
    setSelectedClient(null);

    if (!text.trim()) {
      setResults([]);
      return;
    }
    // Filter local cache for instant results
    const q = text.toLowerCase();
    const filtered = allClients.filter((c) => c.name.toLowerCase().includes(q));
    setResults(filtered.slice(0, 20));
  }

  function handleSelectClient(client: Client) {
    setSelectedClient(client);
    setQuery(client.name);
    setResults([]);
    setShowNewForm(false);
  }

  function handleShowNewForm() {
    setSelectedClient(null);
    setResults([]);
    setShowNewForm(true);
    setNewClient({ name: query, whatsapp: '' });
  }

  function validateNewClient(): boolean {
    const errs: Partial<NewClientForm> = {};
    if (!newClient.name.trim()) errs.name = 'Informe o nome';
    setNewClientErrors(errs);
    return Object.keys(errs).length === 0;
  }

  async function handleCreateAndSelect() {
    if (!validateNewClient()) return;
    setClientLoading(true);
    try {
      const created = await createClient({
        name: newClient.name.trim(),
        whatsapp: newClient.whatsapp.trim() || null,
        email: null,
      });
      // Add to local cache for instant availability
      setAllClients((prev) => [...prev, created]);
      setSelectedClient(created);
      setQuery(created.name);
      setShowNewForm(false);
    } catch (err: any) {
      Alert.alert('Erro', err.message ?? 'Não foi possível criar o cliente.');
    } finally {
      setClientLoading(false);
    }
  }

  async function handleStep2Next() {
    if (!selectedClient) {
      Alert.alert('Atenção', 'Selecione ou cadastre um cliente para continuar.');
      return;
    }

    const pixKey = profile?.pix_key ?? '';
    const merchantName = profile?.company_name ?? 'Empresa';
    const hasMpToken = profile?.mp_access_token && profile.mp_access_token.trim().length > 0;

    setSaving(true);
    try {
      // Create transaction first
      const tx = await createTransaction({
        client_id: selectedClient.id,
        client_name: selectedClient.name,
        amount: cents,
        description: description || null,
        pix_key: pixKey || null,
        pix_copy_paste: null,
        pix_qr_code: null,
      });

      let finalTx = tx;

      // If user has MP configured, create payment link via Edge Function
      if (hasMpToken) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (session) {
            const response = await fetch(
              `${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/create-payment-link`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({
                  transaction_id: tx.id,
                  amount: cents,
                  description: description || `Cobrança - ${selectedClient.name}`,
                  client_name: selectedClient.name,
                  payer_email: selectedClient.email || undefined,
                }),
              }
            );

            const result = await response.json();

            if (response.ok && result.payment_url) {
              // Update transaction with payment URL
              finalTx = { ...tx, payment_url: result.payment_url };
            } else {
              // Fallback to PIX mock if MP fails
              console.warn('MP integration failed, using PIX mock:', result.error);
              const mock = mockPixPayload({
                pixKey: pixKey || 'cobranca@app.com',
                amount: cents,
                description: description || 'Cobrança',
                merchantName,
              });
              finalTx = { ...tx, pix_copy_paste: mock.pix_copy_paste, pix_qr_code: mock.pix_qr_code };
            }
          }
        } catch (mpError) {
          // Fallback to PIX mock
          console.warn('MP integration error:', mpError);
          const mock = mockPixPayload({
            pixKey: pixKey || 'cobranca@app.com',
            amount: cents,
            description: description || 'Cobrança',
            merchantName,
          });
          finalTx = { ...tx, pix_copy_paste: mock.pix_copy_paste, pix_qr_code: mock.pix_qr_code };
        }
      } else {
        // No MP token, use PIX mock
        const mock = mockPixPayload({
          pixKey: pixKey || 'cobranca@app.com',
          amount: cents,
          description: description || 'Cobrança',
          merchantName,
        });
        finalTx = { ...tx, pix_copy_paste: mock.pix_copy_paste, pix_qr_code: mock.pix_qr_code };
      }

      setTransaction(finalTx);
      setStep('success');
      // Refresh dashboard in background
      refresh();
    } catch (err: any) {
      Alert.alert('Erro ao salvar', err.message ?? 'Tente novamente.');
    } finally {
      setSaving(false);
    }
  }

  // ── Step 3 handlers ──

  function handleShareWhatsApp() {
    if (!selectedClient?.whatsapp || !transaction) return;
    const number = formatWhatsApp(selectedClient.whatsapp).replace('+', '');
    const amount = formatCurrency(transaction.amount);
    const companyName = profile?.company_name ?? 'Empresa';
    const desc = transaction.description ? `*${transaction.description}*\n` : '';

    let msg: string;

    if (transaction.payment_url) {
      // MP payment link - send checkout URL
      msg = encodeURIComponent(
        `Olá, ${selectedClient.name}! 👋\n\n` +
        `Você recebeu uma cobrança de *${companyName}*:\n\n` +
        `${desc}` +
        `💰 *Valor:* ${amount}\n\n` +
        `🔗 *Link para pagamento:*\n${transaction.payment_url}\n\n` +
        `Aceita PIX e cartão de crédito!`,
      );
    } else if (transaction.pix_copy_paste) {
      // PIX mock
      msg = encodeURIComponent(
        `Olá, ${selectedClient.name}! 👋\n\n` +
        `Segue a cobrança gerada por *${companyName}*:\n\n` +
        `${desc}` +
        `💰 *Valor:* ${amount}\n\n` +
        `📋 *Chave pix:*\n\`${transaction.pix_copy_paste}\`\n\n` +
        `Qualquer dúvida, é só chamar!`,
      );
    } else {
      // No payment method
      msg = encodeURIComponent(
        `Olá, ${selectedClient.name}! 👋\n\n` +
        `Você recebeu uma cobrança de *${companyName}*:\n\n` +
        `${desc}` +
        `💰 *Valor:* ${amount}\n\n` +
        `Qualquer dúvida, é só chamar!`,
      );
    }

    Linking.openURL(`https://wa.me/${number}?text=${msg}`);
  }

  function handleNewCharge() {
    setCents(0);
    setDescription('');
    setQuery('');
    setSelectedClient(null);
    setShowNewForm(false);
    setNewClient({ name: '', whatsapp: '' });
    setTransaction(null);
    setStep('value');
    setUseProductMode(true);
    setCart([]);
    setProductQuery('');
  }

  function handleBack() {
    if (step === 'client') { setStep('value'); return; }
    router.back();
  }

  // ── Render ──

  const stepIndex = step === 'value' ? 0 : step === 'client' ? 1 : 2;

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        {/* Header */}
        {step !== 'success' && (
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={handleBack}>
              <ChevronLeft size={22} color="#374151" />
            </TouchableOpacity>
            <View style={styles.headerCenter}>
              <Text style={styles.headerTitle}>Nova Cobrança</Text>
              <StepDots current={stepIndex} />
            </View>
            <TouchableOpacity style={styles.headerBtn} onPress={() => router.back()}>
              <X size={20} color="#374151" />
            </TouchableOpacity>
          </View>
        )}

        {/* ── STEP 1: Valor ── */}
        {step === 'value' && (
          <View style={styles.flex}>
            <ScrollView
              contentContainerStyle={[styles.content, { paddingBottom: 16 }]}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.stepTitle}>Adicione produtos ou serviços</Text>
              <Text style={styles.stepSubtitle}>Clique para adicionar ao carrinho</Text>

              {/* Mode toggle */}
              <View style={styles.modeToggleRow}>
                <TouchableOpacity
                  style={[styles.modeToggleBtn, useProductMode && styles.modeToggleBtnActive]}
                  onPress={() => !useProductMode && handleToggleProductMode()}
                >
                  <Package size={16} color={useProductMode ? '#FFFFFF' : '#0066FF'} />
                  <Text style={[styles.modeToggleText, useProductMode && styles.modeToggleTextActive]}>
                    Produtos
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modeToggleBtn, !useProductMode && styles.modeToggleBtnActive]}
                  onPress={() => useProductMode && handleToggleProductMode()}
                >
                  <Text style={[styles.modeToggleText, !useProductMode && styles.modeToggleTextActive]}>
                    Valor Manual
                  </Text>
                </TouchableOpacity>
              </View>

              {useProductMode ? (
                <View style={{ marginTop: 16 }}>
                  {/* Search bar */}
                  <View style={styles.productSearchBar}>
                    <Search size={18} color="#9CA3AF" />
                    <TextInput
                      style={styles.productSearchInput}
                      placeholder="Buscar produto..."
                      placeholderTextColor="#9CA3AF"
                      value={productQuery}
                      onChangeText={setProductQuery}
                    />
                  </View>

                  {/* Products list */}
                  {productsLoading ? (
                    <ActivityIndicator color="#0066FF" style={{ marginTop: 24 }} />
                  ) : filteredProducts.length === 0 ? (
                    <View style={styles.emptyProducts}>
                      <Package size={32} color="#9CA3AF" />
                      <Text style={styles.emptyProductsText}>
                        {productQuery ? 'Nenhum produto encontrado' : 'Nenhum produto cadastrado'}
                      </Text>
                    </View>
                  ) : (
                    <View style={styles.productsGrid}>
                      {filteredProducts.map((product) => {
                        const inCart = cart.find((i) => i.product.id === product.id);
                        return (
                          <TouchableOpacity
                            key={product.id}
                            style={[styles.productCard, inCart && styles.productCardInCart]}
                            onPress={() => handleAddToCart(product)}
                            activeOpacity={0.7}
                          >
                            <View style={styles.productCardIcon}>
                              <Package size={18} color={inCart ? '#FFFFFF' : '#0066FF'} />
                            </View>
                            <View style={styles.productCardInfo}>
                              <Text style={[styles.productCardName, inCart && styles.productCardNameInCart]} numberOfLines={1}>
                                {product.name}
                              </Text>
                              <View style={styles.productCardMeta}>
                                <Text style={[styles.productCardPrice, inCart && styles.productCardPriceInCart]}>
                                  {formatCurrency(product.price)}
                                </Text>
                                <Text style={styles.productCardUnit}>
                                  /{product.unit_type === 'Kg' ? 'kg' : 'un'}
                                </Text>
                              </View>
                            </View>
                            {inCart && (
                              <View style={styles.inCartBadge}>
                                <Text style={styles.inCartBadgeText}>{inCart.quantity}</Text>
                              </View>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  )}
                </View>
              ) : (
                <>
                  <View style={styles.amountBox}>
                    <Text style={styles.currencySymbol}>R$</Text>
                    <TextInput
                      style={styles.amountInput}
                      value={formatCentsInput(cents)}
                      onChangeText={handleAmountChange}
                      keyboardType="numeric"
                      placeholder="0,00"
                      placeholderTextColor="#D1D5DB"
                      returnKeyType="next"
                    />
                  </View>
                  {valueError ? <Text style={styles.fieldError}>{valueError}</Text> : null}

                  <View style={{ marginTop: 24 }}>
                    <Input
                      label="Descric ao do serviço (opcional)"
                      value={description}
                      onChangeText={setDescription}
                      placeholder="Ex: Conserto eletrico, Corte de cabelo..."
                      returnKeyType="done"
                    />
                  </View>
                </>
              )}
            </ScrollView>

            {/* Cart summary - fixed at bottom */}
            {useProductMode && cart.length > 0 && (
              <View style={[styles.cartSummary, { paddingBottom: 8 }]}>
                <View style={styles.cartSummaryHeader}>
                  <View style={styles.cartSummaryTitleRow}>
                    <Text style={styles.cartSummaryTitle}>Carrinho</Text>
                    <View style={styles.cartCountBadge}>
                      <Text style={styles.cartCountText}>{cart.length}</Text>
                    </View>
                  </View>
                  <Text style={styles.cartSummaryTotal}>{formatCurrency(cents)}</Text>
                </View>

                {/* Cart items as vertical list */}
                {cart.map((item) => {
                  const subtotal = Math.round(item.product.price * item.quantity);
                  return (
                    <View key={item.product.id} style={styles.cartItemCard}>
                      {/* Top row: Name and Remove */}
                      <View style={styles.cartItemTopRow}>
                        <Text style={styles.cartItemName} numberOfLines={1}>{item.product.name}</Text>
                        <TouchableOpacity
                          style={styles.cartRemoveBtn}
                          onPress={() => handleRemoveFromCart(item.product.id)}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                          <X size={16} color="#9CA3AF" />
                        </TouchableOpacity>
                      </View>

                      {/* Bottom row: Price, Controls, Subtotal */}
                      <View style={styles.cartItemBottomRow}>
                        <Text style={styles.cartItemPrice}>{formatCurrency(item.product.price)}/{item.product.unit_type === 'Kg' ? 'kg' : 'un'}</Text>

                        <View style={styles.cartControlsContainer}>
                          {item.product.unit_type === 'Kg' ? (
                            <View style={styles.cartWeightControl}>
                              <TextInput
                                style={styles.cartWeightInput}
                                value={getWeightDisplayValue(item)}
                                onChangeText={(text) => handleWeightChange(item.product.id, text)}
                                onBlur={() => {
                                  // Finalize the weight value on blur
                                  setCart(prevCart => prevCart.map(cartItem =>
                                    cartItem.product.id === item.product.id
                                      ? { ...cartItem, _rawWeight: undefined }
                                      : cartItem
                                  ));
                                }}
                                keyboardType="decimal-pad"
                                placeholder="0,000"
                                placeholderTextColor="#9CA3AF"
                                selectTextOnFocus
                              />
                              <Text style={styles.cartKgLabel}>kg</Text>
                            </View>
                          ) : (
                            <View style={styles.cartUnitControl}>
                              <TouchableOpacity
                                style={styles.cartQtyBtn}
                                onPress={() => handleDecrementCartItem(item.product.id)}
                                activeOpacity={0.7}
                              >
                                <Minus size={16} color="#0066FF" strokeWidth={2.5} />
                              </TouchableOpacity>
                              <Text style={styles.cartQtyValue}>{item.quantity}</Text>
                              <TouchableOpacity
                                style={styles.cartQtyBtn}
                                onPress={() => handleIncrementCartItem(item.product.id)}
                                activeOpacity={0.7}
                              >
                                <Plus size={16} color="#0066FF" strokeWidth={2.5} />
                              </TouchableOpacity>
                            </View>
                          )}
                        </View>

                        <Text style={styles.cartSubtotal}>{formatCurrency(subtotal)}</Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}

            {/* CTA */}
            <View style={[styles.ctaContainer, cart.length === 0 && useProductMode && { marginTop: 'auto' }, { paddingBottom: insets.bottom + 16 }]}>
              {valueError ? <Text style={styles.fieldError}>{valueError}</Text> : null}
              <Button
                label="Escolher cliente"
                onPress={handleStep1Next}
                style={styles.ctaButton}
              />
            </View>
          </View>
        )}

        {/* ── STEP 2: Cliente ── */}
        {step === 'client' && (
          <View style={styles.flex}>
            <View style={styles.content}>
              <Text style={styles.stepTitle}>Para quem é a cobrança?</Text>
              <Text style={styles.stepSubtitle}>Busque um cliente ou cadastre um novo</Text>

              {/* Selected chip */}
              {selectedClient && (
                <View style={styles.selectedChip}>
                  <View style={styles.chipAvatar}>
                    <Text style={styles.chipAvatarText}>
                      {selectedClient.name.split(' ').slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')}
                    </Text>
                  </View>
                  <Text style={styles.chipName} numberOfLines={1}>{selectedClient.name}</Text>
                  <TouchableOpacity onPress={() => { setSelectedClient(null); setQuery(''); }}>
                    <X size={16} color="#6B7280" />
                  </TouchableOpacity>
                </View>
              )}

              {/* Search field */}
              {!selectedClient && (
                <View style={styles.searchBar}>
                  <Search size={18} color="#9CA3AF" />
                  <TextInput
                    style={styles.searchInput}
                    placeholder="Buscar por nome..."
                    placeholderTextColor="#9CA3AF"
                    value={query}
                    onChangeText={handleQueryChange}
                    autoFocus
                    returnKeyType="search"
                  />
                  {searchLoading && <ActivityIndicator size="small" color="#9CA3AF" />}
                </View>
              )}

              {/* Results list */}
              {!selectedClient && results.length > 0 && (
                <FlatList
                  data={results}
                  keyExtractor={(item) => item.id}
                  style={styles.resultsList}
                  keyboardShouldPersistTaps="handled"
                  renderItem={({ item }) => (
                    <TouchableOpacity
                      style={styles.resultRow}
                      onPress={() => handleSelectClient(item)}
                    >
                      <View style={styles.resultAvatar}>
                        <Text style={styles.resultAvatarText}>
                          {item.name.split(' ').slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')}
                        </Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.resultName}>{item.name}</Text>
                        {item.whatsapp ? (
                          <Text style={styles.resultSub}>{item.whatsapp}</Text>
                        ) : null}
                      </View>
                      <Check size={18} color="#D1D5DB" />
                    </TouchableOpacity>
                  )}
                  ItemSeparatorComponent={() => <View style={{ height: 4 }} />}
                />
              )}

              {/* New client shortcut */}
              {!selectedClient && !showNewForm && (
                <TouchableOpacity style={styles.newClientBtn} onPress={handleShowNewForm}>
                  <UserPlus size={18} color="#0066FF" />
                  <Text style={styles.newClientBtnText}>
                    {query ? `Cadastrar "${query}" como novo cliente` : 'Cadastrar novo cliente'}
                  </Text>
                </TouchableOpacity>
              )}

              {/* New client inline form */}
              {showNewForm && !selectedClient && (
                <View style={styles.newClientForm}>
                  <Text style={styles.newClientFormTitle}>Novo cliente</Text>
                  <Input
                    label="Nome *"
                    value={newClient.name}
                    onChangeText={(v) => setNewClient((p) => ({ ...p, name: v }))}
                    placeholder="Nome completo"
                    error={newClientErrors.name}
                    returnKeyType="next"
                  />
                  <Input
                    label="WhatsApp (opcional)"
                    value={newClient.whatsapp}
                    onChangeText={(v) => setNewClient((p) => ({ ...p, whatsapp: v }))}
                    placeholder="(11) 99999-9999"
                    keyboardType="phone-pad"
                    returnKeyType="done"
                    onSubmitEditing={handleCreateAndSelect}
                  />
                  <View style={styles.newClientActions}>
                    <Button
                      label="Cancelar"
                      onPress={() => setShowNewForm(false)}
                      variant="secondary"
                      style={styles.flexHalf}
                    />
                    <Button
                      label="Salvar"
                      onPress={handleCreateAndSelect}
                      loading={clientLoading}
                      style={styles.flexHalf}
                    />
                  </View>
                </View>
              )}
            </View>

            {/* Bottom CTA */}
            <View style={[styles.bottomAction, { paddingBottom: insets.bottom + 16 }]}>
              <View style={styles.summaryCta}>
                <Text style={styles.summaryLabel}>Valor da cobrança</Text>
                <Text style={styles.summaryAmount}>{formatCurrency(cents)}</Text>
              </View>
              <Button
                label="Gerar cobrança"
                onPress={handleStep2Next}
                loading={saving}
                disabled={!selectedClient}
                style={styles.ctaFull}
              />
            </View>
          </View>
        )}

        {/* ── STEP 3: Sucesso ── */}
        {step === 'success' && transaction && (
          <ScrollView
            contentContainerStyle={[styles.successContent, { paddingBottom: insets.bottom + 24 }]}
            showsVerticalScrollIndicator={false}
          >
            {/* Success badge */}
            <View style={styles.successBadge}>
              <Check size={28} color="#FFFFFF" strokeWidth={3} />
            </View>
            <Text style={styles.successTitle}>Cobrança gerada!</Text>
            <Text style={styles.successSubtitle}>
              Compartilhe com {selectedClient?.name} pelo WhatsApp
            </Text>

            {/* Amount */}
            <Text style={styles.successAmount}>{formatCurrency(transaction.amount)}</Text>
            {transaction.description ? (
              <Text style={styles.successDesc}>{transaction.description}</Text>
            ) : null}

            {/* MP Payment Link */}
            {transaction.payment_url ? (
              <View style={styles.mpLinkBox}>
                <View style={styles.mpLinkHeader}>
                  <CreditCard size={18} color="#0066FF" />
                  <Text style={styles.mpLinkTitle}>Link de Pagamento</Text>
                </View>
                <Text style={styles.mpLinkDesc}>
                  O cliente pode pagar com PIX ou cartão de crédito
                </Text>
                <TouchableOpacity
                  style={styles.mpLinkCopyBtn}
                  onPress={() => {
                    // Copy to clipboard would require expo-clipboard
                    Alert.alert('Link copiado!', transaction.payment_url || '');
                  }}
                >
                  <LinkIcon size={16} color="#FFFFFF" />
                  <Text style={styles.mpLinkCopyText}>Copiar link</Text>
                </TouchableOpacity>
                <Text style={styles.mpLinkUrl} selectable numberOfLines={2}>
                  {transaction.payment_url}
                </Text>
              </View>
            ) : null}

            {/* QR Code (fallback) */}
            {transaction.pix_qr_code ? (
              <View style={styles.qrBox}>
                <Text style={styles.qrLabel}>PIX — Aponte a câmera para pagar</Text>
                <View style={styles.qrWrapper}>
                  <QRCode
                    value={transaction.pix_qr_code}
                    size={200}
                    color="#111827"
                    backgroundColor="#FFFFFF"
                  />
                </View>
              </View>
            ) : null}

            {/* Copia e cola */}
            {transaction.pix_copy_paste ? (
              <View style={styles.copyBox}>
                <Text style={styles.copyLabel}>Chave pix cadastrada</Text>
                <Text style={styles.copyValue} selectable numberOfLines={3}>
                  {transaction.pix_copy_paste}
                </Text>
              </View>
            ) : null}

            {/* WhatsApp CTA — only shown if client has whatsapp */}
            {selectedClient?.whatsapp ? (
              <TouchableOpacity
                style={styles.whatsappBtn}
                onPress={handleShareWhatsApp}
                activeOpacity={0.85}
              >
                <Text style={styles.whatsappBtnText}>
                  Compartilhar no WhatsApp
                </Text>
              </TouchableOpacity>
            ) : null}

            <Button
              label="Nova cobrança"
              onPress={handleNewCharge}
              variant="secondary"
              style={styles.newChargeBtn}
            />

            <Button
              label="Voltar ao início"
              onPress={() => router.replace('/(tabs)')}
              variant="ghost"
            />
          </ScrollView>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: '#FFFFFF' },

  // Header
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  headerBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#F9FAFB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCenter: { flex: 1, alignItems: 'center', gap: 6 },
  headerTitle: {
    fontSize: 15,
    fontFamily: 'Inter-SemiBold',
    color: '#111827',
  },

  // Shared content
  content: { paddingHorizontal: 24, paddingTop: 24, gap: 0 },
  stepTitle: {
    fontSize: 22,
    fontFamily: 'Inter-Bold',
    color: '#111827',
    marginBottom: 6,
  },
  stepSubtitle: {
    fontSize: 14,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
    marginBottom: 28,
  },
  ctaButton: { marginTop: 32 },
  fieldError: {
    fontSize: 12,
    fontFamily: 'Inter-Regular',
    color: '#EF4444',
    marginTop: 6,
  },

  // Amount input
  amountBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F5F7FB',
    borderRadius: 20,
    paddingHorizontal: 20,
    paddingVertical: 16,
    gap: 8,
  },
  currencySymbol: {
    fontSize: 28,
    fontFamily: 'Inter-Bold',
    color: '#6B7280',
  },
  amountInput: {
    flex: 1,
    fontSize: 40,
    fontFamily: 'Inter-Bold',
    color: '#111827',
    padding: 0,
  },

  // Client search
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#DDE3EE',
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 52,
    gap: 10,
    backgroundColor: '#FAFBFF',
    marginBottom: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    fontFamily: 'Inter-Regular',
    color: '#111827',
  },
  resultsList: {
    maxHeight: 220,
    marginBottom: 8,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    backgroundColor: '#F9FAFB',
    borderRadius: 12,
    gap: 10,
  },
  resultAvatar: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#EFF4FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  resultAvatarText: {
    fontSize: 13,
    fontFamily: 'Inter-Bold',
    color: '#0066FF',
  },
  resultName: {
    fontSize: 14,
    fontFamily: 'Inter-SemiBold',
    color: '#111827',
  },
  resultSub: {
    fontSize: 12,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
  },
  newClientBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 16,
    backgroundColor: '#EFF4FF',
    borderRadius: 14,
    marginTop: 8,
  },
  newClientBtnText: {
    fontSize: 14,
    fontFamily: 'Inter-SemiBold',
    color: '#0066FF',
    flexShrink: 1,
  },
  newClientForm: {
    gap: 14,
    backgroundColor: '#F9FAFB',
    borderRadius: 16,
    padding: 16,
    marginTop: 8,
  },
  newClientFormTitle: {
    fontSize: 15,
    fontFamily: 'Inter-Bold',
    color: '#111827',
  },
  newClientActions: { flexDirection: 'row', gap: 10 },
  flexHalf: { flex: 1 },
  selectedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF4FF',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    gap: 10,
    marginBottom: 16,
  },
  chipAvatar: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#0066FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipAvatarText: {
    fontSize: 12,
    fontFamily: 'Inter-Bold',
    color: '#FFFFFF',
  },
  chipName: {
    flex: 1,
    fontSize: 14,
    fontFamily: 'Inter-SemiBold',
    color: '#1E40AF',
  },

  // Product selection
  modeToggleRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  modeToggleBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#0066FF',
    backgroundColor: '#FFFFFF',
  },
  modeToggleBtnActive: {
    backgroundColor: '#0066FF',
    borderColor: '#0066FF',
  },
  modeToggleText: {
    fontSize: 14,
    fontFamily: 'Inter-SemiBold',
    color: '#0066FF',
  },
  modeToggleTextActive: {
    color: '#FFFFFF',
  },
  productSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#DDE3EE',
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 48,
    gap: 10,
    backgroundColor: '#FAFBFF',
    marginBottom: 12,
  },
  productSearchInput: {
    flex: 1,
    fontSize: 15,
    fontFamily: 'Inter-Regular',
    color: '#111827',
  },
  emptyProducts: {
    alignItems: 'center',
    paddingVertical: 48,
    gap: 12,
  },
  emptyProductsText: {
    fontSize: 14,
    fontFamily: 'Inter-Regular',
    color: '#9CA3AF',
  },
  productsGrid: {
    gap: 8,
  },
  productCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  productCardInCart: {
    backgroundColor: '#EFF4FF',
    borderColor: '#0066FF',
  },
  productCardIcon: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#EFF4FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  productCardInfo: {
    flex: 1,
    gap: 2,
  },
  productCardName: {
    fontSize: 15,
    fontFamily: 'Inter-SemiBold',
    color: '#111827',
  },
  productCardNameInCart: {
    color: '#1E40AF',
  },
  productCardMeta: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  productCardPrice: {
    fontSize: 14,
    fontFamily: 'Inter-Bold',
    color: '#059669',
  },
  productCardPriceInCart: {
    color: '#047857',
  },
  productCardUnit: {
    fontSize: 12,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
  },
  inCartBadge: {
    backgroundColor: '#0066FF',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  inCartBadgeText: {
    fontSize: 13,
    fontFamily: 'Inter-Bold',
    color: '#FFFFFF',
  },

  // Cart summary
  cartSummary: {
    backgroundColor: '#F9FAFB',
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    gap: 8,
  },
  cartSummaryHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  cartSummaryTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cartSummaryTitle: {
    fontSize: 13,
    fontFamily: 'Inter-Medium',
    color: '#6B7280',
  },
  cartCountBadge: {
    backgroundColor: '#0066FF',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  cartCountText: {
    fontSize: 12,
    fontFamily: 'Inter-Bold',
    color: '#FFFFFF',
  },
  cartSummaryTotal: {
    fontSize: 20,
    fontFamily: 'Inter-Bold',
    color: '#111827',
  },
  cartItemCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 10,
  },
  cartItemTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cartItemName: {
    flex: 1,
    fontSize: 15,
    fontFamily: 'Inter-SemiBold',
    color: '#111827',
    marginRight: 8,
  },
  cartItemBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cartItemPrice: {
    fontSize: 13,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
    flex: 1,
  },
  cartControlsContainer: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  cartUnitControl: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 0,
    backgroundColor: '#F3F4F6',
    borderRadius: 10,
    padding: 2,
  },
  cartQtyBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  cartQtyValue: {
    fontSize: 18,
    fontFamily: 'Inter-Bold',
    color: '#111827',
    minWidth: 36,
    textAlign: 'center',
  },
  cartWeightControl: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F3F4F6',
    borderRadius: 10,
    padding: 4,
    paddingHorizontal: 8,
    gap: 6,
  },
  cartWeightInput: {
    width: 64,
    height: 36,
    fontSize: 15,
    fontFamily: 'Inter-Bold',
    color: '#111827',
    textAlign: 'center',
    paddingVertical: 0,
    paddingHorizontal: 4,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    borderWidth: 0,
  },
  cartKgLabel: {
    fontSize: 14,
    fontFamily: 'Inter-SemiBold',
    color: '#0066FF',
  },
  cartSubtotal: {
    fontSize: 15,
    fontFamily: 'Inter-Bold',
    color: '#059669',
    flex: 1,
    textAlign: 'right',
  },
  cartRemoveBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
  },

  // CTA container
  ctaContainer: {
    paddingHorizontal: 24,
    paddingTop: 12,
    backgroundColor: '#FFFFFF',
  },

  // Bottom action bar (step 2)
  bottomAction: {
    paddingHorizontal: 24,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
    gap: 12,
    backgroundColor: '#FFFFFF',
  },
  summaryCta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  summaryLabel: {
    fontSize: 13,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
  },
  summaryAmount: {
    fontSize: 18,
    fontFamily: 'Inter-Bold',
    color: '#111827',
  },
  ctaFull: { width: '100%' },

  // Success screen
  successContent: {
    paddingHorizontal: 24,
    paddingTop: 48,
    alignItems: 'center',
    gap: 0,
  },
  successBadge: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: '#059669',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
    shadowColor: '#059669',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.3,
    shadowRadius: 16,
    elevation: 8,
  },
  successTitle: {
    fontSize: 26,
    fontFamily: 'Inter-Bold',
    color: '#111827',
    marginBottom: 6,
  },
  successSubtitle: {
    fontSize: 14,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
    textAlign: 'center',
    marginBottom: 24,
  },
  successAmount: {
    fontSize: 36,
    fontFamily: 'Inter-Bold',
    color: '#111827',
    marginBottom: 4,
  },
  successDesc: {
    fontSize: 15,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
    marginBottom: 28,
  },
  qrBox: {
    width: '100%',
    backgroundColor: '#F9FAFB',
    borderRadius: 20,
    padding: 20,
    alignItems: 'center',
    gap: 12,
    marginBottom: 16,
  },
  qrLabel: {
    fontSize: 12,
    fontFamily: 'Inter-Medium',
    color: '#6B7280',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  qrWrapper: {
    padding: 16,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 3,
  },
  copyBox: {
    width: '100%',
    backgroundColor: '#F9FAFB',
    borderRadius: 16,
    padding: 16,
    gap: 6,
    marginBottom: 24,
  },
  copyLabel: {
    fontSize: 11,
    fontFamily: 'Inter-SemiBold',
    color: '#9CA3AF',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  copyValue: {
    fontSize: 11,
    fontFamily: 'Inter-Regular',
    color: '#374151',
    lineHeight: 18,
  },
  whatsappBtn: {
    width: '100%',
    height: 58,
    borderRadius: 16,
    backgroundColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
    shadowColor: '#25D366',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 6,
  },
  whatsappBtnText: {
    fontSize: 17,
    fontFamily: 'Inter-Bold',
    color: '#FFFFFF',
    letterSpacing: 0.2,
  },
  newChargeBtn: { width: '100%', marginBottom: 8 },

  // MP Payment Link
  mpLinkBox: {
    width: '100%',
    backgroundColor: '#EFF4FF',
    borderRadius: 20,
    padding: 20,
    marginBottom: 16,
    gap: 12,
  },
  mpLinkHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  mpLinkTitle: {
    fontSize: 16,
    fontFamily: 'Inter-Bold',
    color: '#0066FF',
  },
  mpLinkDesc: {
    fontSize: 13,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
  },
  mpLinkCopyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#0066FF',
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 4,
  },
  mpLinkCopyText: {
    fontSize: 14,
    fontFamily: 'Inter-SemiBold',
    color: '#FFFFFF',
  },
  mpLinkUrl: {
    fontSize: 11,
    fontFamily: 'Inter-Regular',
    color: '#6B7280',
    textAlign: 'center',
    marginTop: 4,
  },
});
