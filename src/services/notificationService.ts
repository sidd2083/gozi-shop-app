import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Haptics from 'expo-haptics';

export const SHOP_ORDER_CHANNEL_ID = 'gozi_shop_orders_loud';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export async function setupShopNotifications(): Promise<string | null> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(SHOP_ORDER_CHANNEL_ID, {
      name: 'New Shop Orders (Loud Alert)',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 600, 200, 600, 200, 600],
      lightColor: '#0F766E',
      sound: 'default',
      bypassDnd: true,
      enableVibrate: true,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  }

  const { status: existing } = await Notifications.getPermissionsAsync();
  let finalStatus = existing;
  if (existing !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') return null;

  try {
    const tokenRes = await Notifications.getExpoPushTokenAsync();
    return tokenRes.data || null;
  } catch {
    return null;
  }
}

export async function triggerLoudShopOrderAlert(subOrderNumber: string, itemCount: number): Promise<void> {
  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  } catch {
    // ignore
  }

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `New Gozi Order: ${subOrderNumber}`,
        body: `${itemCount} item(s) waiting for acceptance! Tap to accept now.`,
        sound: true,
        priority: Notifications.AndroidNotificationPriority.MAX,
        vibrate: [0, 500, 200, 500, 200, 500],
      },
      trigger: null,
    });
  } catch {
    // ignore in web preview
  }
}
