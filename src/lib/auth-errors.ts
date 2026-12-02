type AuthErrorShape = {
  code?: string;
  status?: number;
  message?: string;
};

export const getAuthErrorMessage = (
  error: unknown,
  fallback: string,
): string => {
  const authError = (error && typeof error === 'object' ? error : {}) as AuthErrorShape;
  const code = authError.code?.toLowerCase() ?? '';
  const message = authError.message?.toLowerCase() ?? '';

  if (code.includes('sms_provider_not_configured') || message.includes('sms provider not configured')) {
    return 'Le fournisseur SMS n’est pas configuré dans Supabase. Vérifiez Authentication → Providers → Phone et les identifiants Twilio.';
  }
  if (code.includes('phone_provider_disabled') || message.includes('phone provider is disabled')) {
    return 'La connexion par téléphone est désactivée dans Supabase. Activez le fournisseur Phone.';
  }
  if (code.includes('over_sms_send_rate_limit') || message.includes('sms send rate limit')) {
    return 'Trop de SMS ont été demandés. Attendez quelques minutes avant de réessayer.';
  }
  if (code.includes('over_request_rate_limit') || message.includes('rate limit')) {
    return 'Trop de tentatives ont été effectuées. Patientez avant de recommencer.';
  }
  if (code.includes('captcha') || message.includes('captcha')) {
    return 'La vérification anti-robot a échoué. Actualisez la page puis réessayez.';
  }
  if (code.includes('otp_expired') || message.includes('expired')) {
    return 'Ce code a expiré. Demandez un nouveau code SMS.';
  }
  if (code.includes('otp') || message.includes('token has expired') || message.includes('invalid token')) {
    return 'Le code SMS est incorrect ou expiré. Vérifiez les six chiffres reçus.';
  }
  if (code.includes('user_already_exists') || message.includes('already registered')) {
    return 'Ce numéro possède déjà un compte. Connectez-vous plutôt que de créer un nouveau compte.';
  }
  if (code.includes('invalid_credentials') || message.includes('invalid login credentials')) {
    return 'Numéro, email ou mot de passe incorrect.';
  }
  if (message.includes('failed to fetch') || message.includes('network')) {
    return 'Connexion au service d’authentification impossible. Vérifiez votre réseau et l’URL Supabase.';
  }
  if (authError.status && authError.status >= 500) {
    return 'Le service d’authentification Supabase rencontre une panne temporaire. Réessayez plus tard.';
  }

  return authError.message || fallback;
};
