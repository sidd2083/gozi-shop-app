import React, { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Eye, EyeOff, Lock, Store, User } from 'lucide-react-native';
import { signInShopPartner } from '../services/shopAppService';
import { Shop, ShopAccountMapping } from '../types/shop';

interface LoginScreenProps {
  onAuthenticated: (shop: Shop, account: ShopAccountMapping) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onAuthenticated }) => {
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async () => {
    if (!loginId.trim() || !password) {
      setError('Enter your Shop ID / Email and password.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const res = await signInShopPartner(loginId, password);
      onAuthenticated(res.shop, res.account);
    } catch (err: any) {
      setError(err?.message || 'Sign in failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.container}
    >
      <View style={styles.card}>
        <View style={styles.logoBadge}>
          <Store size={30} color="#FFFFFF" />
        </View>
        <Text style={styles.brand}>GOZI PARTNER</Text>
        <Text style={styles.title}>Shop Owner Sign In</Text>
        <Text style={styles.subtitle}>
          Use the same Shop ID or Email & Password as the Gozi Shop Web Dashboard.
        </Text>

        {error ? <Text style={styles.errorBox}>{error}</Text> : null}

        <View style={styles.inputRow}>
          <User size={18} color="#64748B" />
          <TextInput
            style={styles.input}
            placeholder="Shop ID or Email (e.g. kirana_01)"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            value={loginId}
            onChangeText={setLoginId}
          />
        </View>

        <View style={styles.inputRow}>
          <Lock size={18} color="#64748B" />
          <TextInput
            style={styles.input}
            placeholder="Password"
            secureTextEntry={!showPass}
            value={password}
            onChangeText={setPassword}
          />
          <TouchableOpacity onPress={() => setShowPass(!showPass)}>
            {showPass ? <EyeOff size={18} color="#64748B" /> : <Eye size={18} color="#64748B" />}
          </TouchableOpacity>
        </View>

        <TouchableOpacity style={styles.primaryBtn} onPress={handleLogin} disabled={loading}>
          {loading ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.primaryBtnText}>Sign In to Shop App</Text>
          )}
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F766E', justifyContent: 'center', padding: 20 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 24, padding: 24, elevation: 6 },
  logoBadge: {
    width: 60,
    height: 60,
    borderRadius: 18,
    backgroundColor: '#0F766E',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 14,
  },
  brand: { fontSize: 12, fontWeight: '900', color: '#0F766E', letterSpacing: 1.4 },
  title: { fontSize: 23, fontWeight: '800', color: '#0F172A', marginTop: 4 },
  subtitle: { fontSize: 13, color: '#475569', marginTop: 6, marginBottom: 18, lineHeight: 19 },
  errorBox: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
    borderWidth: 1,
    color: '#B91C1C',
    padding: 12,
    borderRadius: 12,
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 14,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 52,
    marginBottom: 12,
    gap: 10,
  },
  input: { flex: 1, fontSize: 15, color: '#0F172A', fontWeight: '600' },
  primaryBtn: {
    backgroundColor: '#0F766E',
    height: 54,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 6,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
});
