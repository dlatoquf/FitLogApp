import AsyncStorage from "@react-native-async-storage/async-storage";
import { syncAllData } from "../../../hooks/useGoogleSheets";
import { useFocusEffect } from "@react-navigation/native";
import * as FileSystem from "expo-file-system/legacy";
import * as Print from "expo-print";
import { router } from "expo-router";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Clipboard,
  Animated,
  Dimensions,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  Share,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Purchases from "react-native-purchases";
import { shareTextTemplate } from "@react-native-kakao/share";
import * as Application from "expo-application";
import { Colors } from "../../../constants/Colors";
import { API_URL, APP_STORE_URL, PLAY_STORE_URL } from "../../../constants/api";

interface TodayPt {
  note?: string | null;
  scheduleId?: number;
  memberId: number;
  memberName: string;
  time: string;
  ptRemaining: number;
  completed?: boolean;
  isManual?: boolean;
  sessionType?: string; // "PT" | "OT"
  isNoShow?: boolean;   // 명시적 NO_SHOW 처리됨
  otSessionCount?: number; // OT 누적 횟수
}

interface HomeData {
  trainerId: number;
  trainerName: string;
  totalMembers: number;
  todaySchedules: number;
  todayPtList: TodayPt[];
  trainerCode: string;
  plan: string;
  trialEndDate?: string | null;
  goalSessions: number | null;
  goalRevenue: number | null;
  monthSessions: number;
  monthRevenue: number;
  monthRevenueDetails: {
    memberName: string;
    sessions: number;
    amount: number;
    memo?: string;
    date?: string;
    contractId?: number;
    manualMemberId?: number;
  }[];
  noShowCount: number;
}

interface Member {
  id: number;
  user: { name: string };
  ptRemaining: number;
  connected?: boolean;
}

interface ManualMemberItem {
  id: number;
  name: string;
  ptRemaining: number | null;
  isActive?: boolean;
  ptEndedAt?: string | null;
}

interface CombinedPayMember {
  id: number;
  name: string;
  ptRemaining: number;
  isManual: boolean;
  isDisconnected: boolean;
  isPtExpired: boolean;
  originalLinked: Member | null;
  originalManual: ManualMemberItem | null;
}

interface Noti {
  notificationId: number;
  type: string;
  content: string;
  isRead: boolean;
  createdAt: string;
}

const NOTI_ICON: Record<string, string> = {
  WORKOUT_LOG: "💪",
  SCHEDULE: "📅",
  FEEDBACK: "💬",
  PT_EXPIRY: "⏰",
  GENERAL: "🔔",
};

export default function TrainerHomeScreen() {
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<HomeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [inviteVisible, setInviteVisible] = useState(false);
  const [actionModal, setActionModal] = useState<{ visible: boolean; item: TodayPt | null }>({ visible: false, item: null });
  const [notifications, setNotifications] = useState<Noti[]>([]);
  const [paymentVisible, setPaymentVisible] = useState(false);
  const [trialNoticeVisible, setTrialNoticeVisible] = useState(false);
  const [allNoticeVisible, setAllNoticeVisible] = useState(false);
  const [allNoticeContent, setAllNoticeContent] = useState("");
  const [allNoticeSending, setAllNoticeSending] = useState(false);
  const [pendingPurchase, setPendingPurchase] = useState<(() => void) | null>(null);

  // 목표 설정 모달
  const [eventPopupVisible, setEventPopupVisible] = useState(false);
  const [goalModal, setGoalModal] = useState(false);
  const [goalModalMode, setGoalModalMode] = useState<"sessions" | "revenue" | "both">("both");
  const [goalSessionsInput, setGoalSessionsInput] = useState("");
  const [goalRevenueInput, setGoalRevenueInput] = useState("");
  const [savingGoal, setSavingGoal] = useState(false);
  const [goalNudgeVisible, setGoalNudgeVisible] = useState(false);
  const [pendingPayAfterGoal, setPendingPayAfterGoal] = useState(false);

  // 메모 확인/수정 팝업 (contractId가 null이면 읽기 전용)
  const [memoPopup, setMemoPopup] = useState<{
    contractId: number | null;
    memo: string;
  } | null>(null);
  const [memoEditText, setMemoEditText] = useState("");
  const [savingMemo, setSavingMemo] = useState(false);

  // 결제 삭제 / 위약금 모달
  const [penaltyModal, setPenaltyModal] = useState<{ contractId: number; memberName: string } | null>(null);
  const [penaltyAmountInput, setPenaltyAmountInput] = useState("");
  const [savingPenalty, setSavingPenalty] = useState(false);

  const handleDeleteContract = (contractId: number) => {
    Alert.alert(
      "결제내역 삭제",
      "결제내역이 사라집니다. 정말 삭제하시겠어요?",
      [
        { text: "취소", style: "cancel" },
        {
          text: "삭제",
          style: "destructive",
          onPress: async () => {
            try {
              const jwt = await AsyncStorage.getItem("jwt");
              const res = await fetch(`${API_URL}/api/payment/contracts/${contractId}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${jwt}` },
              });
              if (!res.ok) throw new Error("삭제 실패");
              fetchHome();
            } catch (e: any) {
              Alert.alert("오류", e.message);
            }
          },
        },
        {
          text: "환불 및 위약금",
          onPress: () => {
            setPenaltyAmountInput("");
            setPenaltyModal({ contractId, memberName: "" });
          },
        },
      ],
    );
  };

  const handleDeleteContractWithName = (contractId: number, memberName: string) => {
    Alert.alert(
      "결제내역 삭제",
      "결제내역이 사라집니다. 정말 삭제하시겠어요?",
      [
        { text: "취소", style: "cancel" },
        {
          text: "삭제",
          style: "destructive",
          onPress: async () => {
            try {
              const jwt = await AsyncStorage.getItem("jwt");
              const res = await fetch(`${API_URL}/api/payment/contracts/${contractId}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${jwt}` },
              });
              if (!res.ok) throw new Error("삭제 실패");
              fetchHome();
            } catch (e: any) {
              Alert.alert("오류", e.message);
            }
          },
        },
        {
          text: "환불 및 위약금",
          onPress: () => {
            setPenaltyAmountInput("");
            setPenaltyModal({ contractId, memberName });
          },
        },
      ],
    );
  };

  const savePenalty = async () => {
    if (!penaltyModal) return;
    setSavingPenalty(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const res = await fetch(`${API_URL}/api/payment/contracts/${penaltyModal.contractId}/penalty`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
        body: JSON.stringify({ amount: parseInt(penaltyAmountInput.replace(/,/g, "")) || 0 }),
      });
      if (!res.ok) throw new Error("위약금 적용 실패");
      setPenaltyModal(null);
      fetchHome();
    } catch (e: any) {
      Alert.alert("오류", e.message);
    } finally {
      setSavingPenalty(false);
    }
  };

  // 결제 수정 모달
  const [editModal, setEditModal] = useState(false);
  const [editContractId, setEditContractId] = useState<number | null>(null);
  const [editManualMemberId, setEditManualMemberId] = useState<number | null>(
    null,
  );
  const [editSessionsInput, setEditSessionsInput] = useState("");
  const [editAmountInput, setEditAmountInput] = useState("");
  const [editOriginalSessions, setEditOriginalSessions] = useState(0);
  const [savingEdit, setSavingEdit] = useState(false);

  const openEditModal = (d: {
    contractId?: number;
    manualMemberId?: number;
    sessions: number;
    amount: number;
    memo?: string;
  }) => {
    if (!d.contractId && !d.manualMemberId) return;
    setEditContractId(d.contractId ?? null);
    setEditManualMemberId(d.manualMemberId ?? null);
    setEditOriginalSessions(d.sessions);
    setEditSessionsInput(String(d.sessions));
    setEditAmountInput(d.amount.toLocaleString());
    setEditModal(true);
  };

  const saveEdit = async () => {
    if (!editContractId && !editManualMemberId) return;
    setSavingEdit(true);
    const body = {
      sessions: parseInt(editSessionsInput) || editOriginalSessions,
      amount: parseInt(editAmountInput.replace(/,/g, "")),
    };
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const url = editContractId
        ? `${API_URL}/api/trainer/members/contracts/${editContractId}`
        : `${API_URL}/api/trainer/manual-members/${editManualMemberId}`;
      const res = await fetch(url, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("수정 실패");
      setEditModal(false);
      if (revenueMonthOffset === 0) {
        fetchHome();
      } else {
        fetchMonthRevenue(revenueMonthOffset);
      }
    } catch (e: any) {
      Alert.alert("오류", e.message);
    } finally {
      setSavingEdit(false);
    }
  };

  // 결제 추가 모달
  const [payAddModal, setPayAddModal] = useState(false);
  const PAY_SCREEN_W = Dimensions.get("window").width;
  const payAddSlide = useRef(new Animated.Value(PAY_SCREEN_W)).current;
  const closePayAddPanel = () => {
    setPayExpiredMode(false);
    Animated.timing(payAddSlide, { toValue: PAY_SCREEN_W, duration: 240, useNativeDriver: true }).start(() => setPayAddModal(false));
  };
  const [payMembers, setPayMembers] = useState<Member[]>([]);
  const [payManualMembers, setPayManualMembers] = useState<ManualMemberItem[]>(
    [],
  );
  const [payCombinedMembers, setPayCombinedMembers] = useState<CombinedPayMember[]>([]);
  const [payPtExpiredMembers, setPayPtExpiredMembers] = useState<CombinedPayMember[]>([]);
  const [payExpiredMode, setPayExpiredMode] = useState(false);
  const [payMembersLoading, setPayMembersLoading] = useState(false);
  const [payMemberSearch, setPayMemberSearch] = useState("");
  const [paySelectedMember, setPaySelectedMember] = useState<Member | null>(
    null,
  );
  const [paySelectedManualMember, setPaySelectedManualMember] =
    useState<ManualMemberItem | null>(null);
  const [paySessionsInput, setPaySessionsInput] = useState("");
  const [payAmountInput, setPayAmountInput] = useState("");
  const [payMemoInput, setPayMemoInput] = useState("");
  const [addingPay, setAddingPay] = useState(false);
  const [payContractDateInput, setPayContractDateInput] = useState("");

  // 신규 회원 모드
  const [payMemberType, setPayMemberType] = useState<"existing" | "new">(
    "existing",
  );
  const [payNewName, setPayNewName] = useState("");
  const [payNewPhone, setPayNewPhone] = useState("");

  // 온보딩 팝업

  // 월별 매출 네비게이션
  const [revenueMonthOffset, setRevenueMonthOffset] = useState(0); // 0 = 이번 달
  const [selectedMonthRevenue, setSelectedMonthRevenue] = useState<{
    monthRevenue: number;
    monthRevenueDetails: any[];
  } | null>(null);
  const [loadingRevenue, setLoadingRevenue] = useState(false);
  const [revMenuOpen, setRevMenuOpen] = useState(false);
  // 월 선택 목록에 표시할 월별 매출 (offset → 금액)
  const [revByMonth, setRevByMonth] = useState<Record<number, number>>({});

  // ── 월 레이블 / 키 헬퍼 ────────────────────────────────────────────────────
  const getMonthLabel = (offset: number): string => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() + offset);
    return `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
  };
  const getShortMonthLabel = (offset: number): string => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() + offset);
    return `${d.getMonth() + 1}월`;
  };
  const getMonthKey = (offset: number): string => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  };
  const getTodayStr = (): string => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  // ── 특정 월 매출 조회 ────────────────────────────────────────────────────
  const fetchMonthRevenue = async (offset: number) => {
    setLoadingRevenue(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const month = getMonthKey(offset);
      const res = await fetch(`${API_URL}/api/trainer/revenue?month=${month}`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (res.ok) {
        const d = await res.json();
        setSelectedMonthRevenue({
          monthRevenue: d.monthRevenue,
          monthRevenueDetails: d.monthRevenueDetails ?? [],
        });
      }
    } catch {
    } finally {
      setLoadingRevenue(false);
    }
  };

  // 목록을 열 때마다 최근 12개월 매출 조회
  useEffect(() => {
    if (!revMenuOpen) return;
    (async () => {
      const jwt = await AsyncStorage.getItem("jwt");
      await Promise.all(
        Array.from({ length: 11 }, (_, k) => -(k + 1)).map(async (off) => {
          try {
            const res = await fetch(`${API_URL}/api/trainer/revenue?month=${getMonthKey(off)}`, {
              headers: { Authorization: `Bearer ${jwt}` },
            });
            if (!res.ok) return;
            const d = await res.json();
            setRevByMonth((prev) => ({ ...prev, [off]: d.monthRevenue ?? 0 }));
          } catch {}
        }),
      );
    })();
  }, [revMenuOpen]);

  // ── PDF 생성 & 공유 ──────────────────────────────────────────────────────
  const generatePdf = async () => {
    const monthLabel = getMonthLabel(revenueMonthOffset);
    const revenue =
      revenueMonthOffset === 0
        ? (data?.monthRevenue ?? 0)
        : (selectedMonthRevenue?.monthRevenue ?? 0);
    const details: any[] =
      revenueMonthOffset === 0
        ? (data?.monthRevenueDetails ?? [])
        : (selectedMonthRevenue?.monthRevenueDetails ?? []);

    const totalSessions = details.reduce(
      (sum, d) => sum + (d.sessions ?? 0),
      0,
    );

    const rows = details
      .map(
        (d, i) => `
        <tr style="background:${i % 2 === 0 ? "#ffffff" : "#f8faf8"};">
          <td style="padding:10px 12px;border-bottom:1px solid #e8e8e8;color:#555;font-size:13px;">${d.date ?? "-"}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e8e8e8;font-weight:600;font-size:13px;">${d.memberName}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e8e8e8;text-align:center;font-size:13px;">${d.sessions}회</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e8e8e8;text-align:right;font-weight:700;color:#2E7D32;font-size:13px;">${Number(d.amount).toLocaleString()}원</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e8e8e8;color:#888;font-size:12px;">${d.memo ?? "-"}</td>
        </tr>
      `,
      )
      .join("");

    const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, 'Apple SD Gothic Neo', sans-serif; background: #fff; color: #111; padding: 40px 48px; }
    .header { border-bottom: 3px solid #2E7D32; padding-bottom: 20px; margin-bottom: 28px; }
    .header-top { display: flex; justify-content: space-between; align-items: flex-end; }
    .title { font-size: 22px; font-weight: 800; color: #111; }
    .subtitle { font-size: 13px; color: #888; margin-top: 4px; }
    .badge { background: #2E7D32; color: #fff; font-size: 11px; font-weight: 700; padding: 3px 10px; border-radius: 20px; }
    .summary { display: flex; gap: 16px; margin-bottom: 28px; }
    .summary-card { flex: 1; background: #f6fbf7; border: 1.5px solid #c8e6c9; border-radius: 12px; padding: 18px 20px; }
    .summary-label { font-size: 11px; color: #666; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 6px; }
    .summary-value { font-size: 24px; font-weight: 800; color: #2E7D32; }
    .summary-value.dark { color: #111; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    thead tr { background: #2E7D32; }
    thead th { padding: 11px 12px; color: #fff; font-weight: 700; font-size: 12px; text-align: left; }
    thead th.center { text-align: center; }
    thead th.right { text-align: right; }
    tfoot tr { background: #f0f7f0; }
    tfoot td { padding: 11px 12px; font-weight: 800; font-size: 13px; border-top: 2px solid #2E7D32; }
    tfoot td.right { text-align: right; color: #2E7D32; }
    tfoot td.center { text-align: center; }
    .empty { text-align: center; padding: 48px; color: #bbb; font-size: 14px; }
    .footer { margin-top: 36px; padding-top: 16px; border-top: 1px solid #eee; display: flex; justify-content: space-between; align-items: center; }
    .footer-brand { font-size: 13px; font-weight: 800; color: #2E7D32; }
    .footer-date { font-size: 11px; color: #aaa; }
  </style>
</head>
<body>
  <div class="header">
    <div class="header-top">
      <div>
        <div class="title">${monthLabel} 매출 리포트</div>
        <div class="subtitle">${data?.trainerName ?? ""} 트레이너</div>
      </div>
      <div class="badge">FitLog</div>
    </div>
  </div>

  <div class="summary">
    <div class="summary-card">
      <div class="summary-label">이달 총 매출</div>
      <div class="summary-value">${Number(revenue).toLocaleString()}원</div>
    </div>
    <div class="summary-card">
      <div class="summary-label">결제 건수</div>
      <div class="summary-value dark">${details.length}건</div>
    </div>
    <div class="summary-card">
      <div class="summary-label">총 수업 수</div>
      <div class="summary-value dark">${totalSessions}회</div>
    </div>
  </div>

  ${
    rows.length > 0
      ? `
  <table>
    <thead>
      <tr>
        <th style="width:70px;">날짜</th>
        <th>회원명</th>
        <th class="center" style="width:60px;">수업</th>
        <th class="right" style="width:110px;">결제금액</th>
        <th style="width:140px;">메모</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
    <tfoot>
      <tr>
        <td colspan="2" style="font-weight:800;">합계</td>
        <td class="center">${totalSessions}회</td>
        <td class="right">${Number(revenue).toLocaleString()}원</td>
        <td></td>
      </tr>
    </tfoot>
  </table>
  `
      : `<div class="empty">이 달 결제 내역이 없어요</div>`
  }

  <div class="footer">
    <div class="footer-brand">FitLog</div>
    <div class="footer-date">생성일: ${new Date().toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" })}</div>
  </div>
</body>
</html>`;

    try {
      const { uri } = await Print.printToFileAsync({ html, base64: false });
      const fileName = `FitLog_${data?.trainerName ?? "트레이너"}_${monthLabel}_매출리포트.pdf`;
      const destUri = (FileSystem.cacheDirectory ?? "") + fileName;
      await FileSystem.moveAsync({ from: uri, to: destUri });

      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(destUri, {
          mimeType: "application/pdf",
          dialogTitle: `${monthLabel} 매출 리포트`,
          UTI: "com.adobe.pdf",
        });
      } else {
        Alert.alert("알림", "이 기기에서는 공유를 지원하지 않아요.");
      }
    } catch (e: any) {
      Alert.alert("오류", e.message ?? "PDF 생성 실패");
    }
  };

  // ── 초대 버튼 핸들러 ──────────────────────────────────────────────────────
  const handleInvitePress = () => {
    const plan = (data?.plan ?? "FREE").toUpperCase();
    const isInTrial = !!data?.trialEndDate && new Date(data.trialEndDate) > new Date();
    if (plan === "FREE" && !isInTrial && (data?.totalMembers ?? 0) >= 5) {
      setPaymentVisible(true);
    } else {
      setInviteVisible(true);
    }
  };

  const inviteDragGesture = Gesture.Pan()
    .runOnJS(true)
    .onEnd((e) => {
      if (e.translationY > 60) setInviteVisible(false);
    });
  const payScrollRef = useRef<ScrollView>(null);

  const payAddDragGesture = Gesture.Pan()
    .runOnJS(true)
    .onEnd((e) => {
      if (e.translationY > 60) setPayAddModal(false);
    });
  const goalDragGesture = Gesture.Pan()
    .runOnJS(true)
    .onEnd((e) => {
      if (e.translationY > 60) setGoalModal(false);
    });

  const fetchHome = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const headers = { Authorization: `Bearer ${jwt}` };
      const [homeRes, notiRes] = await Promise.all([
        fetch(`${API_URL}/api/trainer/home`, { headers }),
        fetch(`${API_URL}/api/notifications`, { headers }),
      ]);
      if (!homeRes.ok) throw new Error("홈 데이터 조회 실패");
      const homeData = await homeRes.json();
      console.log("[Home] plan:", homeData.plan, "trialEndDate:", homeData.trialEndDate);
      setData(homeData);

      // 결제 추가용 회원 목록 미리 로드
      try {
        const membersRes = await fetch(`${API_URL}/api/trainer/members`, {
          headers,
        });
        if (membersRes.ok) {
          const members = await membersRes.json();


          members.sort((a: any, b: any) => {
            const aDisconnected = a.connected === false ? 1 : 0;
            const bDisconnected = b.connected === false ? 1 : 0;

            if (aDisconnected !== bDisconnected) {
              return aDisconnected - bDisconnected;
            }

            return (a.ptRemaining ?? 0) - (b.ptRemaining ?? 0);
          });

          setPayMembers(members);
        }
      } catch {}

      // RevenueCat userId 연결 (초기화는 _layout.tsx에서 앱 시작 시 완료됨)
      try {
        const jwt = await AsyncStorage.getItem("jwt");
        if (jwt) {
          const payload = JSON.parse(atob(jwt.split(".")[1]));
          const userId = String(payload.sub ?? payload.userId ?? payload.id);
          await Purchases.logIn(userId);
        }
      } catch (e) {
        console.log("RevenueCat logIn 실패:", e);
      }

      if (notiRes.ok) setNotifications((await notiRes.json()).slice(0, 10));
    } catch (e: any) {
      Alert.alert("오류", e?.message ?? "데이터를 불러오지 못했어요.");
    } finally {
      setLoading(false);
      setRefreshing(false);
      if (!isRefresh) {
        AsyncStorage.getItem("firstLogin").then(async (flag) => {
          if (flag === "1") {
            await AsyncStorage.removeItem("firstLogin");
            await AsyncStorage.setItem("firstGoalSaved", "1");
            setGoalSessionsInput("");
            setGoalRevenueInput("");
            setGoalModalMode("both");
            setGoalModal(true);
          } else {
            // 기존 가입자인데 목표 미설정 시에도 팝업
            setData((prev) => {
              if (prev && prev.goalSessions == null && prev.goalRevenue == null) {
                AsyncStorage.getItem("goalNudgeDismissed").then((dismissed) => {
                  if (!dismissed) {
                    setGoalSessionsInput("");
                    setGoalRevenueInput("");
                    setGoalModalMode("both");
                    setGoalModal(true);
                  }
                });
              }
              return prev;
            });
          }
        });
      }
    }
  };

  const saveGoals = async () => {
    setSavingGoal(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const res = await fetch(`${API_URL}/api/trainer/goals`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({
          goalSessions: goalModalMode !== "revenue"
            ? (goalSessionsInput ? parseInt(goalSessionsInput) : null)
            : data?.goalSessions ?? null,
          goalRevenue: goalModalMode !== "sessions"
            ? (goalRevenueInput ? parseInt(goalRevenueInput.replace(/,/g, "")) : null)
            : data?.goalRevenue ?? null,
        }),
      });
      if (!res.ok) throw new Error("저장 실패");
      setGoalModal(false);
      const isFirstGoal = await AsyncStorage.getItem("firstGoalSaved");
      if (isFirstGoal === "1") {
        await AsyncStorage.removeItem("firstGoalSaved");
        await AsyncStorage.setItem("showMemberWelcome", "1");
        router.replace("/(tabs)/trainer/members" as any);
        return;
      }
      if (pendingPayAfterGoal) {
        setPendingPayAfterGoal(false);
        openPayModal();
      }
      fetchHome();
    } catch (e: any) {
      Alert.alert("오류", e.message);
    } finally {
      setSavingGoal(false);
    }
  };

  const openPayModal = async () => {
    const isInTrial = !!data?.trialEndDate && new Date(data.trialEndDate) > new Date();
    if (
      (data?.plan ?? "FREE").toUpperCase() === "FREE" &&
      !isInTrial &&
      (data?.totalMembers ?? 0) >= 5
    ) {
      setPaymentVisible(true);
      return;
    }
    setPaySelectedMember(null);
    setPaySelectedManualMember(null);
    setPaySessionsInput("");
    setPayAmountInput("");
    setPayMemoInput("");
    setPayContractDateInput(getTodayStr());
    setPayMemberType("existing");
    setPayNewName("");
    setPayNewPhone("");
    setPayMemberSearch("");
    setPayMembers([]);
    setPayManualMembers([]);
    setPayCombinedMembers([]);
    setPayPtExpiredMembers([]);
    setPayMembersLoading(true);
    payAddSlide.setValue(PAY_SCREEN_W);
    setPayAddModal(true);
    Animated.timing(payAddSlide, { toValue: 0, duration: 280, useNativeDriver: true }).start();
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const [membersRes, manualRes] = await Promise.all([
        fetch(`${API_URL}/api/trainer/members`, {
          headers: { Authorization: `Bearer ${jwt}` },
        }),
        fetch(`${API_URL}/api/trainer/manual-members`, {
          headers: { Authorization: `Bearer ${jwt}` },
        }),
      ]);

      const combined: CombinedPayMember[] = [];

      if (membersRes.ok) {
        const members = await membersRes.json();
        setPayMembers(members);
        members.forEach((m: any) => {
          const isDisconnected = m.connected === false;
          // PT 만료: 연결해제 + PT 잔여 0회 + ptEndedAt 있는 경우만
          const isPtExpired = isDisconnected && m.ptRemaining === 0 && !!m.ptEndedAt;
          combined.push({
            id: m.id,
            name: m.user?.name ?? "",
            ptRemaining: m.ptRemaining ?? 0,
            isManual: false,
            isDisconnected,
            isPtExpired,
            originalLinked: m as Member,
            originalManual: null,
          });
        });
      }
      if (manualRes.ok) {
        const manualMembers = await manualRes.json();
        setPayManualMembers(manualMembers);
        manualMembers.forEach((m: any) => {
          // PT 만료: ptRemaining=0 + ptEndedAt 있음 + 7일 이상 경과한 경우만 (isActive=false 단독은 제외)
          const isPtExpired = (() => {
            if (!m.ptEndedAt || !m.ptTotal || m.ptRemaining !== 0) return false;
            const ended = new Date(m.ptEndedAt);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            ended.setHours(0, 0, 0, 0);
            return today.getTime() - ended.getTime() >= 7 * 24 * 60 * 60 * 1000;
          })();
          const isInactive = m.isActive === false;
          combined.push({
            id: m.id,
            name: m.name ?? "",
            ptRemaining: m.ptRemaining ?? 0,
            isManual: true,
            isDisconnected: isInactive, // 비활성 미연동은 주 목록 제외용으로 isDisconnected 활용
            isPtExpired,
            originalLinked: null,
            originalManual: m as ManualMemberItem,
          });
        });
      }

      combined.sort((a, b) => a.name.localeCompare(b.name, "ko"));
      // 활성 회원만: 연결해제/비활성 제외, PT 만료도 제외
      const filtered = combined.filter((m) => !m.isPtExpired && !m.isDisconnected);
      // PT 만료 회원만 (PT 재등록 대상)
      const expired = combined.filter((m) => m.isPtExpired);

      setPayCombinedMembers(filtered);
      setPayPtExpiredMembers(expired);
    } catch {
    } finally {
      setPayMembersLoading(false);
    }
  };

  const sendAllNotice = async () => {
    if (!allNoticeContent.trim()) return;
    setAllNoticeSending(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const res = await fetch(`${API_URL}/api/trainer/notices/all`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
        body: JSON.stringify({ content: allNoticeContent.trim() }),
      });
      if (!res.ok) throw new Error();
      const result = await res.json();
      setAllNoticeVisible(false);
      setAllNoticeContent("");
      Alert.alert("완료", `${result.count}명의 회원에게 공지를 보냈어요.`);
    } catch {
      Alert.alert("오류", "공지 전송 중 오류가 발생했어요.");
    } finally {
      setAllNoticeSending(false);
    }
  };

  const handlePayButtonPress = () => {
    if (data?.goalSessions == null && data?.goalRevenue == null) {
      setGoalNudgeVisible(true);
    } else {
      openPayModal();
    }
  };

  const addPayment = async () => {
    if (!paySelectedMember && !paySelectedManualMember) {
      Alert.alert("알림", "회원을 선택해주세요.");
      return;
    }
    if (!paySessionsInput) {
      Alert.alert("알림", "수업 수를 입력해주세요.");
      return;
    }
    if (!payAmountInput) {
      Alert.alert("알림", "금액을 입력해주세요.");
      return;
    }
    setAddingPay(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      let memberName = "";

      if (paySelectedManualMember) {
        // 미연동 회원 — PT 추가 엔드포인트 사용
        const res = await fetch(
          `${API_URL}/api/trainer/manual-members/${paySelectedManualMember.id}/pt`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${jwt}`,
            },
            body: JSON.stringify({
              sessions: parseInt(paySessionsInput),
              amount: parseInt(payAmountInput.replace(/,/g, "")),
              memo: payMemoInput.trim() || undefined,
              paymentDate: payContractDateInput.trim() || undefined,
            }),
          },
        );
        if (!res.ok) throw new Error("결제 추가 실패");
        memberName = paySelectedManualMember.name;
      } else if (paySelectedMember) {
        // 연동 회원 — 기존 pt/add 엔드포인트 사용
        const res = await fetch(
          `${API_URL}/api/trainer/members/${paySelectedMember.id}/pt/add`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${jwt}`,
            },
            body: JSON.stringify({
              sessions: parseInt(paySessionsInput),
              amount: parseInt(payAmountInput.replace(/,/g, "")),
              memo: payMemoInput.trim() || undefined,
              contractDate: payContractDateInput.trim() || undefined,
              startDate: payContractDateInput.trim() || getTodayStr(),
            }),
          },
        );
        if (!res.ok) throw new Error("결제 추가 실패");
        memberName = paySelectedMember.user.name;
      }

      closePayAddPanel();
      setPaySelectedMember(null);
      setPaySelectedManualMember(null);
      setPaySessionsInput("");
      setPayAmountInput("");
      setPayMemoInput("");
      fetchHome();
      // Google Sheets 자동 동기화 (백그라운드)
      syncAllData().catch(() => {});
      Alert.alert("완료", `${memberName}님 결제가 추가됐어요!`);
    } catch (e: any) {
      Alert.alert("오류", e.message);
    } finally {
      setAddingPay(false);
    }
  };

  // 신규 회원 결제 등록 (manual_members 테이블에 저장)
  const addNewMemberPayment = async () => {
    // 전체 무료 제공 중 - 제한 없음
    if (!payNewName.trim()) {
      Alert.alert("알림", "회원 이름을 입력해주세요.");
      return;
    }
    if (!payNewPhone.trim()) {
      Alert.alert(
        "알림",
        "전화번호를 입력해주세요.",
      );
      return;
    }
    if (!paySessionsInput) {
      Alert.alert("알림", "수업 수를 입력해주세요.");
      return;
    }
    if (!payAmountInput) {
      Alert.alert("알림", "금액을 입력해주세요.");
      return;
    }
    setAddingPay(true);
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      const res = await fetch(`${API_URL}/api/trainer/manual-members`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({
          name: payNewName.trim(),
          phone: payNewPhone.trim(), // 필수값으로 변경
          ptTotal: parseInt(paySessionsInput),
          amount: parseInt(payAmountInput.replace(/,/g, "")),
          paymentDate: payContractDateInput.trim() || null,
          memo: payMemoInput.trim() || null,
        }),
      });
      if (!res.ok) throw new Error("등록 실패");
      closePayAddPanel();
      setPayMemberType("existing");
      setPayNewName("");
      setPayNewPhone("");
      setPaySessionsInput("");
      setPayAmountInput("");
      setPayMemoInput("");
      fetchHome();
      Alert.alert("완료", `${payNewName.trim()}님이 신규 회원으로 등록됐어요!`);
    } catch (e: any) {
      Alert.alert("오류", e.message);
    } finally {
      setAddingPay(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      fetchHome();
    }, []),
  );

  useFocusEffect(
    useCallback(() => {
      (async () => {
        const now = new Date();
        const isAugust = now.getMonth() === 7; // 0-indexed, 7 = 8월
        if (!isAugust) return;
        const today = now.toISOString().slice(0, 10);
        const dismissed = await AsyncStorage.getItem("event_popup_dismissed");
        if (dismissed !== today) setEventPopupVisible(true);
      })();
    }, []),
  );

  const updateChecked = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (updateChecked.current) return;
      updateChecked.current = true;
      (async () => {
        try {
          const CURRENT_VERSION = Application.nativeApplicationVersion ?? "0.0.0";
          const parseVer = (v: string) => v.split(".").map(Number);
          const isNewer = (a: string, b: string) => {
            const [a1,a2,a3] = parseVer(a);
            const [b1,b2,b3] = parseVer(b);
            return a1 > b1 || (a1===b1 && a2 > b2) || (a1===b1 && a2===b2 && a3 > b3);
          };
          // 백엔드 버전 우선 체크 (iTunes 캐시 문제 우회)
          let latest: string | undefined;
          try {
            const vRes = await fetch(`${API_URL}/api/app/version`);
            if (vRes.ok) {
              const vJson = await vRes.json();
              latest = vJson.minVersion;
            }
          } catch {}
          // 서버 최소버전 + 앱스토어(iOS) 최신버전 중 더 높은 값을 기준으로 안내
          if (Platform.OS === "ios") {
            try {
              const res = await fetch(`https://itunes.apple.com/lookup?id=6769366090&country=kr&t=${Date.now()}`);
              const json = await res.json();
              const storeVer: string | undefined = json.results?.[0]?.version;
              if (storeVer && (!latest || isNewer(storeVer, latest))) latest = storeVer;
            } catch {}
          }
          if (latest && isNewer(latest, CURRENT_VERSION)) {
            Alert.alert(
              "업데이트 안내",
              `새 버전(${latest})이 출시됐어요!\n업데이트 후 이용해주세요.`,
              [
                { text: "나중에" },
                { text: "업데이트", onPress: () => Linking.openURL(Platform.OS === "android" ? PLAY_STORE_URL : APP_STORE_URL) },
              ],
            );
          }
        } catch (e) {
          console.log("[업데이트 체크] 오류:", e);
        }
      })();
    }, []),
  );

  const handleCopy = () => {
    const code = data?.trainerCode ?? "";
    Clipboard.setString(code);
    Alert.alert("복사됐어요!", `트레이너 코드 ${code} 가 복사됐어요.`);
  };

  const handleKakaoShare = async () => {
    const code = data?.trainerCode ?? "";
    const trainerName = data?.trainerName ?? "트레이너";
    const safeText = String(`안녕하세요! ${trainerName} 트레이너입니다.\n\nFitLog 앱에서 아래 코드를 입력하면 바로 연결돼요!\n\n트레이너 코드: ${code}`);
    const template = {
      text: safeText,
      link: {
        mobileWebUrl: "https://fitlog-api.duckdns.org/download",
        webUrl: "https://fitlog-api.duckdns.org/download",
      },
      buttons: [
        {
          title: "FitLog 앱 설치하기",
          link: {
            mobileWebUrl: "https://fitlog-api.duckdns.org/download",
            webUrl: "https://fitlog-api.duckdns.org/download",
          },
        },
      ],
    };
    console.log("[Kakao] shareTextTemplate 시작, template:", JSON.stringify(template));
    try {
      const result = await shareTextTemplate({ template });
      console.log("[Kakao] 성공:", JSON.stringify(result));
    } catch (e: any) {
      console.log("[Kakao] 실패 전체:", JSON.stringify(e));
      console.log("[Kakao] code:", e?.code);
      console.log("[Kakao] message:", e?.message);
      console.log("[Kakao] domain:", e?.domain);
      console.log("[Kakao] userInfo:", JSON.stringify(e?.userInfo));
      Alert.alert(
        "카카오 공유 실패",
        `code: ${e?.code ?? "-"}\ndomain: ${e?.domain ?? "-"}\nmessage: ${e?.message ?? String(e)}\nuserInfo: ${JSON.stringify(e?.userInfo ?? {})}`,
      );
    }
  };

  const markAllRead = async () => {
    try {
      const jwt = await AsyncStorage.getItem("jwt");
      await fetch(`${API_URL}/api/notifications/read-all`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${jwt}` },
      });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    } catch {}
  };

  if (loading) {
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: "#fff",
        }}
      >
        <ActivityIndicator color={Colors.green} size="large" />
      </View>
    );
  }

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  return (
    <>
      <ScrollView
        style={{ flex: 1, backgroundColor: "#fff" }}
        contentContainerStyle={{
          paddingHorizontal: 12,
          paddingTop: 56,
          paddingBottom: 32,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => fetchHome(true)}
            tintColor={Colors.green}
          />
        }
      >
        {/* 인사 + 알림 버튼 */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "flex-start",
            marginBottom: 16,
            paddingLeft: 8,
          }}
        >
          <View>
            <Text
              style={{ fontSize: 14, color: Colors.textMuted, marginBottom: 2 }}
            >
              안녕하세요
            </Text>
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <Text
                style={{ fontSize: 24, fontWeight: "800", color: Colors.text }}
              >
                {data?.trainerName ?? "-"}님
              </Text>
              {(() => {
                if (data?.trialEndDate) {
                  const daysLeft = Math.max(0, Math.ceil((new Date(data.trialEndDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)));
                  return (
                    <View style={{ backgroundColor: "#FFF0E6", borderWidth: 1, borderColor: "#F97316", borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                      <Text style={{ fontSize: 11, fontWeight: "700", color: "#EA6C00" }}>
                        {daysLeft === 0 ? "무료체험 오늘까지" : `무료체험 ${daysLeft}일`}
                      </Text>
                    </View>
                  );
                }
                if ((data?.plan ?? "FREE").toUpperCase() === "PRO") {
                  return (
                    <View style={{ backgroundColor: Colors.greenLight, borderWidth: 1, borderColor: Colors.green + "44", borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                      <Text style={{ fontSize: 11, fontWeight: "900", color: Colors.green }}>PRO</Text>
                    </View>
                  );
                }
                return (
                  <View style={{ backgroundColor: "#FEF9C3", borderWidth: 1, borderColor: "#FDE047", borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                    <Text style={{ fontSize: 11, fontWeight: "700", color: "#CA8A04" }}>FREE</Text>
                  </View>
                );
              })()}
            </View>
          </View>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              marginTop: 6,
            }}
          >
            {/* 회원 초대 버튼 (compact) */}
            <TouchableOpacity
              onPress={handleInvitePress}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                backgroundColor: (data?.plan ?? "FREE").toUpperCase() === "FREE" && !(!!data?.trialEndDate && new Date(data.trialEndDate) > new Date()) && (data?.totalMembers ?? 0) >= 5 ? "#F3F4F6" : Colors.bgSub,
                borderRadius: 20,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderWidth: 1,
                borderColor: Colors.border,
              }}
            >
              {(data?.plan ?? "FREE").toUpperCase() === "FREE" && !(!!data?.trialEndDate && new Date(data.trialEndDate) > new Date()) && (data?.totalMembers ?? 0) >= 5 && (
                <Text style={{ fontSize: 12 }}>🔒</Text>
              )}
              <Text style={{ fontSize: 12, color: Colors.textSub, fontWeight: "700" }}>
                회원초대
              </Text>
            </TouchableOpacity>
            {/* 전체 공지 버튼 */}
            <TouchableOpacity
              onPress={() => router.push("/(tabs)/trainer/broadcast-notices")}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                backgroundColor: Colors.bgSub,
                borderRadius: 20,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderWidth: 1,
                borderColor: Colors.border,
              }}
            >
              <Text style={{ fontSize: 12, color: Colors.textSub, fontWeight: "700" }}>
                전체공지
              </Text>
            </TouchableOpacity>
            {/* 알림 버튼 */}
            <TouchableOpacity
              onPress={() => router.push("/(tabs)/trainer/notifications")}
              style={{
                width: 36,
                height: 36,
                justifyContent: "center",
                alignItems: "center",
                backgroundColor:
                  unreadCount > 0 ? Colors.greenLight : Colors.bgSub,
                borderRadius: 18,
                borderWidth: 1,
                borderColor:
                  unreadCount > 0 ? Colors.green + "44" : Colors.border,
              }}
            >
              {/* 종 아이콘 */}
              <View
                style={{
                  width: 16,
                  height: 16,
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                <View
                  style={{
                    width: 10,
                    height: 8,
                    backgroundColor:
                      unreadCount > 0 ? Colors.green : Colors.textMuted,
                    borderRadius: 5,
                    borderBottomLeftRadius: 0,
                    borderBottomRightRadius: 0,
                  }}
                />
                <View
                  style={{
                    width: 12,
                    height: 2.5,
                    backgroundColor:
                      unreadCount > 0 ? Colors.green : Colors.textMuted,
                    borderRadius: 1,
                  }}
                />
                <View
                  style={{
                    width: 4,
                    height: 4,
                    borderRadius: 2,
                    borderWidth: 1.5,
                    borderColor:
                      unreadCount > 0 ? Colors.green : Colors.textMuted,
                    marginTop: 1,
                  }}
                />
              </View>
              {unreadCount > 0 && (
                <View
                  style={{
                    position: "absolute",
                    top: 4,
                    right: 4,
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: Colors.green,
                  }}
                />
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* 상단 요약: 총 회원 + 오늘 PT */}
        <View style={{ flexDirection: "row", gap: 10, marginBottom: 16 }}>
          <View
            style={{
              flex: 1,
              backgroundColor: "#fff",
              borderRadius: 16,
              paddingVertical: 8,
              paddingHorizontal: 20,
              borderWidth: 1,
              borderColor: Colors.border,
              alignItems: "center",
            }}
          >
            <Text style={{ fontSize: 26, fontWeight: "900", color: Colors.green }}>
              {data?.totalMembers ?? 0}
            </Text>
            <Text style={{ fontSize: 12, color: Colors.textMuted, marginTop: 2 }}>
              총 회원
            </Text>
          </View>
          <View
            style={{
              flex: 1,
              backgroundColor: "#fff",
              borderRadius: 16,
              paddingVertical: 8,
              paddingHorizontal: 20,
              borderWidth: 1,
              borderColor: Colors.border,
              alignItems: "center",
            }}
          >
            <Text style={{ fontSize: 26, fontWeight: "900", color: Colors.green }}>
              {data?.todayPtList?.filter(item => item.sessionType === "PT").length ?? 0}
            </Text>
            <Text style={{ fontSize: 12, color: Colors.textMuted, marginTop: 4 }}>
              오늘 수업
            </Text>
          </View>
        </View>

        {/* 목표 미설정 시 입력 유도 */}
        {data?.goalSessions == null && data?.goalRevenue == null ? (
          <>
            <TouchableOpacity
              onPress={() => {
                setGoalSessionsInput("");
                setGoalRevenueInput("");
                setGoalModal(true);
              }}
              style={{
                backgroundColor: Colors.greenLight,
                borderRadius: 14,
                borderWidth: 1.5,
                borderColor: Colors.green + "55",
                borderStyle: "dashed",
                padding: 18,
                alignItems: "center",
                marginBottom: 10,
              }}
            >
              <Text
                style={{
                  fontSize: 14,
                  fontWeight: "700",
                  color: Colors.green,
                  marginBottom: 4,
                }}
              >
                목표를 설정해주세요
              </Text>
              <Text style={{ fontSize: 12, color: Colors.textMuted }}>
                목표 수업 수와 목표 매출을 입력하면 진행률을 볼 수 있어요
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handlePayButtonPress}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: Colors.border,
                paddingVertical: 12,
                marginBottom: 16,
                backgroundColor: Colors.bgSub,
              }}
            >
              <Text
                style={{
                  fontSize: 14,
                  fontWeight: "700",
                  color: Colors.textSub,
                }}
              >
                + 결제 추가
              </Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            {/* 이번 달 수업 수 — 수업 목표가 설정된 경우만 표시 */}
            {data?.goalSessions != null && (
              <View
                style={{
                  backgroundColor: "#fff",
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: Colors.border,
                  paddingVertical: 10,
                  paddingHorizontal: 20,
                  marginBottom: 12,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "700",
                      color: Colors.text,
                    }}
                  >
                    이번 달 수업
                  </Text>
                  <TouchableOpacity
                    onPress={() => {
                      setGoalSessionsInput(String(data?.goalSessions ?? ""));
                      setGoalModalMode("sessions");
                      setGoalModal(true);
                    }}
                    style={{
                      borderWidth: 1,
                      borderColor: Colors.border,
                      borderRadius: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      backgroundColor: "#fff",
                    }}
                  >
                    <Text style={{ fontSize: 11, color: Colors.textMuted }}>
                      목표 수업 수정
                    </Text>
                  </TouchableOpacity>
                </View>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "baseline",
                    gap: 4,
                    marginBottom: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 28,
                      fontWeight: "900",
                      color: Colors.green,
                    }}
                  >
                    {data?.monthSessions ?? 0}
                  </Text>
                  <Text style={{ fontSize: 14, color: Colors.textMuted }}>
                    / {data.goalSessions}회
                  </Text>
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "700",
                      color: Colors.green,
                      marginLeft: "auto",
                    }}
                  >
                    {Math.round(
                      ((data?.monthSessions ?? 0) / data.goalSessions) * 100,
                    )}
                    %
                  </Text>
                </View>
                {(data?.noShowCount ?? 0) > 0 && (
                  <Text style={{ fontSize: 11, color: "#EF4444", marginBottom: 8 }}>
                    노쇼 {data?.noShowCount}회
                  </Text>
                )}
                <ProgressBar
                  pct={Math.round(
                    ((data?.monthSessions ?? 0) / data.goalSessions) * 100,
                  )}
                  color={Colors.green}
                />
              </View>
            )}


            {/* 이번 달 매출 — 월별 네비게이션 포함 */}
            {(() => {
              const isCurrentMonth = revenueMonthOffset === 0;
              const displayRevenue = isCurrentMonth
                ? (data?.monthRevenue ?? 0)
                : (selectedMonthRevenue?.monthRevenue ?? 0);
              const displayDetails: any[] = isCurrentMonth
                ? (data?.monthRevenueDetails ?? [])
                : (selectedMonthRevenue?.monthRevenueDetails ?? []);
              return (
                <View
                  style={{
                    backgroundColor: "#fff",
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: Colors.border,
                    paddingVertical: 10,
                    paddingHorizontal: 20,
                    marginBottom: 12,
                  }}
                >
                  {/* 월 네비게이션 */}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                      marginBottom: 10,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        flexShrink: 1,
                      }}
                    >
                      <TouchableOpacity
                        onPress={() => {
                          const next = revenueMonthOffset - 1;
                          setRevenueMonthOffset(next);
                          setSelectedMonthRevenue(null);
                          fetchMonthRevenue(next);
                        }}
                        style={{ padding: 4 }}
                      >
                        <Text style={{ fontSize: 18, color: Colors.textSub }}>
                          ‹
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => setRevMenuOpen((v) => !v)}
                        style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1 }}
                      >
                        <Text
                          numberOfLines={1}
                          style={{
                            fontSize: 14,
                            fontWeight: "700",
                            color: Colors.text,
                            flexShrink: 1,
                          }}
                        >
                          {isCurrentMonth
                            ? "이번 달 매출"
                            : `${getShortMonthLabel(revenueMonthOffset)} 매출`}
                        </Text>
                        <Text style={{ fontSize: 14, color: Colors.textSub }}>{revMenuOpen ? "▴" : "▾"}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => {
                          const next = revenueMonthOffset + 1;
                          if (next > 0) return;
                          setRevenueMonthOffset(next);
                          if (next === 0) {
                            setSelectedMonthRevenue(null);
                          } else {
                            fetchMonthRevenue(next);
                          }
                        }}
                        disabled={revenueMonthOffset >= 0}
                        style={{
                          padding: 4,
                          opacity: revenueMonthOffset >= 0 ? 0.3 : 1,
                        }}
                      >
                        <Text style={{ fontSize: 18, color: Colors.textSub }}>
                          ›
                        </Text>
                      </TouchableOpacity>
                    </View>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        flexShrink: 0,
                      }}
                    >
                      {/* 목표 매출 수정 */}
                      <TouchableOpacity
                        onPress={() => {
                          setGoalRevenueInput(
                            data?.goalRevenue != null
                              ? data.goalRevenue.toLocaleString()
                              : "",
                          );
                          setGoalModalMode("revenue");
                          setGoalModal(true);
                        }}
                        style={{
                          borderWidth: 1,
                          borderColor: Colors.border,
                          borderRadius: 8,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          backgroundColor: "#fff",
                        }}
                      >
                        <Text style={{ fontSize: 11, color: Colors.textMuted }}>
                          목표 매출 수정
                        </Text>
                      </TouchableOpacity>
                      {/* PDF 버튼 */}
                      <TouchableOpacity
                        onPress={generatePdf}
                        style={{
                          backgroundColor: "#fff",
                          borderRadius: 8,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderWidth: 1,
                          borderColor: Colors.border,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: "700", color: Colors.textMuted }}>
                          PDF
                        </Text>
                      </TouchableOpacity>
                      {/* 결제 추가 */}
                      <TouchableOpacity
                        onPress={handlePayButtonPress}
                        accessibilityLabel="결제 추가"
                        hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
                        style={{
                          backgroundColor: Colors.green,
                          borderRadius: 8,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderWidth: 1,
                          borderColor: Colors.green,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: "700", color: "#fff" }}>
                          결제 추가
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>

                  {revMenuOpen && (
                    <View style={{ borderWidth: 1, borderColor: Colors.border, borderRadius: 10, backgroundColor: "#fff", marginBottom: 10, maxHeight: 200, overflow: "hidden" }}>
                      <ScrollView nestedScrollEnabled>
                        {Array.from({ length: 12 }, (_, k) => -k).map((off) => {
                          const sel = off === revenueMonthOffset;
                          return (
                            <TouchableOpacity
                              key={off}
                              onPress={() => {
                                setRevMenuOpen(false);
                                setRevenueMonthOffset(off);
                                if (off === 0) setSelectedMonthRevenue(null);
                                else {
                                  setSelectedMonthRevenue(null);
                                  fetchMonthRevenue(off);
                                }
                              }}
                              style={{ paddingVertical: 11, paddingHorizontal: 14, flexDirection: "row", justifyContent: "space-between", backgroundColor: sel ? Colors.greenLight : "#fff" }}
                            >
                              <Text style={{ fontSize: 14, fontWeight: sel ? "800" : "500", color: sel ? Colors.green : Colors.text }}>
                                {getMonthLabel(off)}{off === 0 ? " (이번 달)" : ""}
                              </Text>
                              <Text style={{ fontSize: 14, fontWeight: sel ? "800" : "600", color: sel ? Colors.green : Colors.textSub }}>
                                {(() => {
                                  const amount = off === 0 ? (data?.monthRevenue ?? 0) : revByMonth[off];
                                  return amount === undefined ? "…" : `${Number(amount).toLocaleString()}원`;
                                })()}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </ScrollView>
                    </View>
                  )}

                  {loadingRevenue ? (
                    <View style={{ paddingVertical: 20, alignItems: "center" }}>
                      <ActivityIndicator size="small" color={Colors.green} />
                    </View>
                  ) : (
                    <>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "baseline",
                          gap: 4,
                          marginBottom: 8,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 24,
                            fontWeight: "900",
                            color: "#F59E0B",
                          }}
                        >
                          {Number(displayRevenue).toLocaleString()}원
                        </Text>
                        {data?.goalRevenue != null && (
                          <>
                            <Text
                              style={{ fontSize: 14, color: Colors.textMuted }}
                            >
                              / {data.goalRevenue.toLocaleString()}원
                            </Text>
                            <Text
                              style={{
                                fontSize: 13,
                                fontWeight: "700",
                                color: "#F59E0B",
                                marginLeft: "auto",
                              }}
                            >
                              {Math.round(
                                (displayRevenue / data.goalRevenue) * 100,
                              )}
                              %
                            </Text>
                          </>
                        )}
                      </View>
                      {data?.goalRevenue != null && (
                        <ProgressBar
                          pct={Math.round(
                            (displayRevenue / data.goalRevenue) * 100,
                          )}
                          color="#F59E0B"
                        />
                      )}
                      {displayDetails.length > 0 && (
                        <View
                          style={{
                            marginTop: 12,
                            borderTopWidth: 1,
                            borderTopColor: Colors.border,
                            paddingTop: 10,
                          }}
                        >
                          <ScrollView
                            style={{ maxHeight: 132 }}
                            showsVerticalScrollIndicator={false}
                            nestedScrollEnabled
                          >
                            {displayDetails.map((d, i) => (
                              <View
                                key={i}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  paddingVertical: 8,
                                  borderBottomWidth:
                                    i < displayDetails.length - 1 ? 1 : 0,
                                  borderBottomColor: Colors.border + "55",
                                  gap: 6,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11,
                                    color: Colors.textMuted,
                                    width: 32,
                                  }}
                                >
                                  {d.date}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: 13,
                                    color: Colors.textSub,
                                    fontWeight: "600",
                                    flex: 1,
                                  }}
                                >
                                  {d.memberName}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: 12,
                                    color: Colors.textMuted,
                                  }}
                                >
                                  {d.sessions}회{"  "}
                                  {Number(d.amount).toLocaleString()}원
                                </Text>
                                {(d.contractId != null ||
                                  d.manualMemberId != null) ? (
                                  <>
                                    <TouchableOpacity
                                      onPress={() => {
                                        setMemoPopup({
                                          contractId: d.contractId ?? null,
                                          memo: d.memo ?? "",
                                        });
                                        setMemoEditText(d.memo ?? "");
                                      }}
                                      style={{
                                        backgroundColor: d.memo
                                          ? Colors.bgSub
                                          : "transparent",
                                        borderRadius: 6,
                                        borderWidth: 1,
                                        borderColor: d.memo
                                          ? Colors.border
                                          : Colors.border + "66",
                                        paddingHorizontal: 5,
                                        paddingVertical: 2,
                                        minWidth: 36,
                                        alignItems: "center",
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontSize: 10,
                                          color: d.memo
                                            ? Colors.textSub
                                            : Colors.textMuted,
                                          fontWeight: "700",
                                        }}
                                      >
                                        {d.memo ? "메모" : "+ 메모"}
                                      </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                      onPress={() => openEditModal(d)}
                                      style={{
                                        borderRadius: 6,
                                        borderWidth: 1,
                                        borderColor: Colors.border,
                                        paddingHorizontal: 7,
                                        paddingVertical: 3,
                                        backgroundColor: Colors.bgSub,
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontSize: 10,
                                          color: Colors.textSub,
                                          fontWeight: "700",
                                        }}
                                      >
                                        수정
                                      </Text>
                                    </TouchableOpacity>
                                    {d.contractId != null && (
                                      <TouchableOpacity
                                        onPress={() => handleDeleteContractWithName(d.contractId!, d.memberName ?? "")}
                                        style={{
                                          borderRadius: 6,
                                          borderWidth: 1,
                                          borderColor: "#ffcccc",
                                          paddingHorizontal: 7,
                                          paddingVertical: 3,
                                          backgroundColor: "#fff5f5",
                                        }}
                                      >
                                        <Text style={{ fontSize: 10, color: "#e53e3e" }}>🗑</Text>
                                      </TouchableOpacity>
                                    )}
                                  </>
                                ) : null}
                              </View>
                            ))}
                          </ScrollView>
                          {displayDetails.length > 3 && (
                            <Text
                              style={{
                                fontSize: 11,
                                color: Colors.textMuted,
                                textAlign: "center",
                                marginTop: 4,
                              }}
                            >
                              스크롤해서 더 보기
                            </Text>
                          )}
                        </View>
                      )}
                      {displayDetails.length === 0 && (
                        <Text
                          style={{
                            fontSize: 13,
                            color: Colors.textMuted,
                            textAlign: "center",
                            paddingVertical: 16,
                          }}
                        >
                          이 달 결제 내역이 없어요
                        </Text>
                      )}
                    </>
                  )}
                </View>
              );
            })()}

            {/* 수업 목표만 있고 매출 목표가 없을 때 목표 수정 버튼 */}
            {data?.goalRevenue == null && data?.goalSessions != null && (
              <TouchableOpacity
                onPress={() => {
                  setGoalSessionsInput(String(data?.goalSessions ?? ""));
                  setGoalRevenueInput("");
                  setGoalModal(true);
                }}
                style={{
                  alignItems: "center",
                  paddingVertical: 8,
                  marginBottom: 4,
                }}
              >
                <Text style={{ fontSize: 12, color: Colors.textMuted }}>
                  목표 수정
                </Text>
              </TouchableOpacity>
            )}
          </>
        )}

        {/* 오늘 수업 일정 */}
        <SectionTitle title="오늘 수업 일정" />
        {data?.todayPtList && data.todayPtList.length > 0 && (
          <Text
            style={{
              fontSize: 11,
              color: Colors.textMuted,
              marginBottom: 8,
              marginTop: -4,
            }}
          >
            회원을 탭하면 PT 일지를 등록할 수 있어요
          </Text>
        )}
        {data?.todayPtList && data.todayPtList.length > 0 ? (
          [...data.todayPtList]
            .sort((a, b) => {
              const now = new Date();
              const [ah, am] = a.time.split(":").map(Number);
              const [bh, bm] = b.time.split(":").map(Number);

              // 시작 시간
              const aStartTime = new Date();
              aStartTime.setHours(ah, am, 0, 0);
              const bStartTime = new Date();
              bStartTime.setHours(bh, bm, 0, 0);

              // 종료 시간: PT 시작 + 1시간
              // 예: 14:00 수업은 15:00이 지나야 지난 일정으로 내려감
              const aEndTime = new Date();
              aEndTime.setHours(ah + 1, am, 0, 0);
              const bEndTime = new Date();
              bEndTime.setHours(bh + 1, bm, 0, 0);

              const aPast = a.completed || a.isNoShow || now > aEndTime;
              const bPast = b.completed || b.isNoShow || now > bEndTime;

              // 지난 일정은 아래로
              if (aPast && !bPast) return 1;
              if (!aPast && bPast) return -1;

              // 같은 그룹 안에서는 시작 시간순
              return aStartTime.getTime() - bStartTime.getTime();
            })
            .map((item) => {
              const isOt = item.sessionType === "OT";
              const isActualNoShow = item.isNoShow;
              const isCompleted = item.completed;

              const avatarColor = isCompleted ? Colors.blue : isActualNoShow ? "#9CA3AF" : isOt ? "#F97316" : Colors.green;
              const bgColor = isCompleted ? Colors.blueBg : isActualNoShow ? "#F3F4F6" : isOt ? "#FFF7ED" : Colors.bgSub;
              const borderColor = isCompleted ? Colors.blue + "55" : isActualNoShow ? "#D1D5DB" : isOt ? "#F9731644" : Colors.border;

              return (
                <View
                  key={`${item.isManual ? "manual" : "linked"}-${item.memberId}-${item.time}`}
                  style={{
                    flexDirection: "row",
                    alignItems: "stretch",
                    backgroundColor: bgColor,
                    borderRadius: 10,
                    marginBottom: 6,
                    borderWidth: 1,
                    borderColor: borderColor,
                    overflow: "hidden",
                    opacity: item.completed || isActualNoShow ? 0.65 : 1,
                  }}
                >
                  {/* 왼쪽 메인 영역 (탭하면 회원 상세) */}
                  <TouchableOpacity
                    onPress={() => {
                      if (isOt) {
                        router.push(`/(tabs)/trainer/member-detail?id=${item.memberId}&type=manual&initialTab=0`);
                      } else if (item.isManual) {
                        router.push(`/(tabs)/trainer/member-detail?id=${item.memberId}&type=manual&initialTab=0`);
                      } else {
                        router.push(`/(tabs)/trainer/member-detail?id=${item.memberId}&initialTab=0`);
                      }
                    }}
                    activeOpacity={0.7}
                    style={{ flex: 1, flexDirection: "row", alignItems: "center", paddingVertical: 8, paddingHorizontal: 12 }}
                  >
                    {/* 성 이니셜 아바타 */}
                    <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: avatarColor, justifyContent: "center", alignItems: "center", marginRight: 10 }}>
                      <Text style={{ fontSize: 12, fontWeight: "800", color: "#fff" }}>{item.memberName[0]}</Text>
                    </View>

                    {/* 이름 + 정보 */}
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.text }}>{item.memberName}</Text>
                        {isOt && (
                          <View style={{ backgroundColor: "#F9731622", borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 }}>
                            <Text style={{ fontSize: 9, fontWeight: "800", color: "#F97316" }}>{`OT ${item.otSessionCount ?? 1}회차`}</Text>
                          </View>
                        )}
                      </View>
                      <Text style={{ fontSize: 11, color: Colors.textMuted }}>
                        {isOt ? `체험 수업` : item.note ? `잔여 ${item.ptRemaining}회 | ${item.note}` : `잔여 ${item.ptRemaining}회`}
                      </Text>
                    </View>

                    {/* 시간 */}
                    <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.textSub, marginLeft: 8 }}>{item.time}</Text>
                  </TouchableOpacity>

                  {/* 구분선 */}
                  <View style={{ width: 1, backgroundColor: borderColor }} />

                  {/* 오른쪽 상태 버튼 */}
                  <TouchableOpacity
                    onPress={() => {
                      if (item.completed) return;
                      if (item.isNoShow) {
                        Alert.alert(
                          `${item.memberName}님 ${item.time} 수업`,
                          "수업을 취소하면 PT 잔여 횟수가 복구돼요.",
                          [
                            { text: "수업 취소", style: "destructive", onPress: async () => {
                              const jwt = await AsyncStorage.getItem("jwt");
                              await fetch(`${API_URL}/api/schedule/confirm/${item.scheduleId}`, { method: "DELETE", headers: { Authorization: `Bearer ${jwt}` } });
                              fetchHome();
                            }},
                            { text: "닫기", style: "cancel" },
                          ],
                        );
                      } else {
                        if (!item.scheduleId) return;
                        setActionModal({ visible: true, item });
                      }
                    }}
                    style={{ width: 56, justifyContent: "center", alignItems: "center" }}
                  >
                    {item.completed ? (
                      <Text style={{ fontSize: 12, fontWeight: "800", color: Colors.blue }}>완료</Text>
                    ) : item.isNoShow ? (
                      <Text style={{ fontSize: 12, fontWeight: "800", color: Colors.textMuted }}>노쇼</Text>
                    ) : (
                      <Text style={{ fontSize: 12, fontWeight: "800", color: isOt ? "#F97316" : Colors.green }}>확정 ›</Text>
                    )}
                  </TouchableOpacity>
                </View>
              );
            })
        ) : (
          <TouchableOpacity
            onPress={() => router.push("/(tabs)/trainer/schedule" as any)}
            style={{
              backgroundColor: Colors.bgSub,
              borderRadius: 12,
              padding: 20,
              alignItems: "center",
              borderWidth: 1,
              borderColor: Colors.border,
              borderStyle: "dashed",
              marginBottom: 8,
              gap: 8,
            }}
          >
            <Text style={{ fontSize: 14, color: Colors.textMuted }}>
              오늘 예정된 PT가 없어요
            </Text>
            <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.green }}>
              + 일정 추가
            </Text>
          </TouchableOpacity>
        )}
      </ScrollView>

      {/* ── 메모 수정 팝업 ──────────────────────────────────────────────── */}
      <Modal
        visible={memoPopup !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setMemoPopup(null)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={{ flex: 1 }}
        >
          <TouchableOpacity
            style={{
              flex: 1,
              backgroundColor: "rgba(0,0,0,0.45)",
              justifyContent: "center",
              alignItems: "center",
              padding: 28,
            }}
            activeOpacity={1}
            onPress={() => setMemoPopup(null)}
          >
            <TouchableOpacity activeOpacity={1} style={{ width: "100%" }}>
              <View
                style={{
                  backgroundColor: "#fff",
                  borderRadius: 18,
                  padding: 22,
                  shadowColor: "#000",
                  shadowOpacity: 0.15,
                  shadowRadius: 20,
                  elevation: 10,
                }}
              >
                {/* 헤더 */}
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 14,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 15,
                      fontWeight: "800",
                      color: Colors.text,
                    }}
                  >
                    결제 메모
                  </Text>
                  <TouchableOpacity
                    onPress={() => setMemoPopup(null)}
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 14,
                      backgroundColor: Colors.bgSub,
                      borderWidth: 1,
                      borderColor: Colors.border,
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ fontSize: 13, color: Colors.textMuted }}>
                      ✕
                    </Text>
                  </TouchableOpacity>
                </View>
                {/* 메모 입력/표시 */}
                <TextInput
                  value={memoEditText}
                  onChangeText={
                    memoPopup?.contractId != null ? setMemoEditText : undefined
                  }
                  editable={memoPopup?.contractId != null}
                  placeholder="메모 없음"
                  placeholderTextColor={Colors.textMuted}
                  multiline
                  style={{
                    backgroundColor: Colors.bgSub,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: Colors.border,
                    padding: 14,
                    fontSize: 14,
                    color: Colors.text,
                    minHeight: 90,
                    textAlignVertical: "top",
                    marginBottom: 16,
                  }}
                />
                {memoPopup?.contractId != null ? (
                  /* 연동 회원 — 저장하기 */
                  <TouchableOpacity
                    onPress={async () => {
                      if (!memoPopup) return;
                      setSavingMemo(true);
                      try {
                        const jwt = await AsyncStorage.getItem("jwt");
                        const res = await fetch(
                          `${API_URL}/api/trainer/members/contracts/${memoPopup.contractId}/memo`,
                          {
                            method: "PATCH",
                            headers: {
                              "Content-Type": "application/json",
                              Authorization: `Bearer ${jwt}`,
                            },
                            body: JSON.stringify({
                              memo: memoEditText.trim() || null,
                            }),
                          },
                        );
                        if (!res.ok) throw new Error("저장 실패");
                        setMemoPopup(null);
                        if (revenueMonthOffset === 0) {
                          fetchHome();
                        } else {
                          fetchMonthRevenue(revenueMonthOffset);
                        }
                      } catch (e: any) {
                        Alert.alert("오류", e.message);
                      } finally {
                        setSavingMemo(false);
                      }
                    }}
                    disabled={savingMemo}
                    style={{
                      backgroundColor: Colors.green,
                      borderRadius: 12,
                      paddingVertical: 13,
                      alignItems: "center",
                      opacity: savingMemo ? 0.6 : 1,
                    }}
                  >
                    <Text
                      style={{ color: "#fff", fontSize: 14, fontWeight: "800" }}
                    >
                      {savingMemo ? "저장 중..." : "저장하기"}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  /* 미연동 회원 — 확인 (읽기 전용, 수정은 수정 버튼 이용) */
                  <TouchableOpacity
                    onPress={() => setMemoPopup(null)}
                    style={{
                      backgroundColor: Colors.bgSub,
                      borderRadius: 12,
                      paddingVertical: 13,
                      alignItems: "center",
                      borderWidth: 1,
                      borderColor: Colors.border,
                    }}
                  >
                    <Text
                      style={{
                        color: Colors.textSub,
                        fontSize: 14,
                        fontWeight: "800",
                      }}
                    >
                      확인
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </TouchableOpacity>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── 위약금 입력 모달 ──────────────────────────────────────────────── */}
      <Modal
        visible={penaltyModal !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPenaltyModal(null)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1 }}>
          <TouchableOpacity
            style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", alignItems: "center", padding: 28 }}
            activeOpacity={1}
            onPress={() => setPenaltyModal(null)}
          >
            <TouchableOpacity activeOpacity={1} style={{ width: "100%" }}>
              <View style={{ backgroundColor: "#fff", borderRadius: 18, padding: 22, shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 20, elevation: 10 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                  <Text style={{ fontSize: 15, fontWeight: "800", color: Colors.text }}>환불 및 위약금</Text>
                  <TouchableOpacity
                    onPress={() => setPenaltyModal(null)}
                    style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: Colors.bgSub, borderWidth: 1, borderColor: Colors.border, justifyContent: "center", alignItems: "center" }}
                  >
                    <Text style={{ fontSize: 13, color: Colors.textMuted }}>✕</Text>
                  </TouchableOpacity>
                </View>
                <Text style={{ fontSize: 13, color: Colors.textSub, marginBottom: 12 }}>
                  기존 결제내역이 위약금 내역으로 변경됩니다.{"\n"}위약금으로 받은 금액을 입력하세요.
                </Text>
                <TextInput
                  value={penaltyAmountInput}
                  onChangeText={(v) => setPenaltyAmountInput(v.replace(/[^0-9]/g, ""))}
                  placeholder="위약금 금액 (원)"
                  placeholderTextColor={Colors.textMuted}
                  keyboardType="numeric"
                  style={{ backgroundColor: Colors.bgSub, borderRadius: 12, borderWidth: 1, borderColor: Colors.border, padding: 14, fontSize: 16, color: Colors.text, marginBottom: 16 }}
                />
                <TouchableOpacity
                  onPress={savePenalty}
                  disabled={savingPenalty}
                  style={{ backgroundColor: "#e53e3e", borderRadius: 12, paddingVertical: 14, alignItems: "center" }}
                >
                  <Text style={{ color: "#fff", fontWeight: "800", fontSize: 15 }}>
                    {savingPenalty ? "저장 중..." : "위약금 적용"}
                  </Text>
                </TouchableOpacity>
              </View>
            </TouchableOpacity>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── 결제 수정 팝업 ──────────────────────────────────────────────── */}
      <Modal
        visible={editModal}
        transparent
        animationType="fade"
        onRequestClose={() => setEditModal(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={{ flex: 1 }}
        >
          <TouchableOpacity
            style={{
              flex: 1,
              backgroundColor: "rgba(0,0,0,0.45)",
              justifyContent: "center",
              alignItems: "center",
              padding: 28,
            }}
            activeOpacity={1}
            onPress={() => setEditModal(false)}
          >
            <TouchableOpacity activeOpacity={1} style={{ width: "100%" }}>
              <View
                style={{
                  backgroundColor: "#fff",
                  borderRadius: 18,
                  padding: 22,
                  shadowColor: "#000",
                  shadowOpacity: 0.15,
                  shadowRadius: 20,
                  elevation: 10,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 20,
                  }}
                >
                  <Text style={{ fontSize: 16, fontWeight: "800", color: Colors.text }}>
                    결제 수정
                  </Text>
                  <TouchableOpacity
                    onPress={() => setEditModal(false)}
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 14,
                      backgroundColor: Colors.bgSub,
                      borderWidth: 1,
                      borderColor: Colors.border,
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ fontSize: 13, color: Colors.textMuted }}>✕</Text>
                  </TouchableOpacity>
                </View>

                <Text style={{ fontSize: 12, fontWeight: "700", color: Colors.textSub, marginBottom: 6 }}>
                  PT 수업 수 (회)
                </Text>
                <TextInput
                  value={editSessionsInput}
                  onChangeText={setEditSessionsInput}
                  keyboardType="number-pad"
                  placeholderTextColor={Colors.textMuted}
                  style={{
                    backgroundColor: Colors.bgSub,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: Colors.border,
                    padding: 12,
                    fontSize: 15,
                    color: Colors.text,
                    marginBottom: 14,
                  }}
                />

                <Text style={{ fontSize: 12, fontWeight: "700", color: Colors.textSub, marginBottom: 6 }}>
                  결제 금액 (원)
                </Text>
                <TextInput
                  value={editAmountInput}
                  onChangeText={(text) => {
                    const digits = text.replace(/[^0-9]/g, "");
                    setEditAmountInput(digits ? Number(digits).toLocaleString() : "");
                  }}
                  keyboardType="number-pad"
                  placeholderTextColor={Colors.textMuted}
                  style={{
                    backgroundColor: Colors.bgSub,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: Colors.border,
                    padding: 12,
                    fontSize: 15,
                    color: Colors.text,
                    marginBottom: 20,
                  }}
                />

                <TouchableOpacity
                  onPress={saveEdit}
                  disabled={savingEdit}
                  style={{
                    backgroundColor: Colors.green,
                    borderRadius: 12,
                    paddingVertical: 13,
                    alignItems: "center",
                    opacity: savingEdit ? 0.6 : 1,
                  }}
                >
                  <Text style={{ color: "#fff", fontSize: 14, fontWeight: "800" }}>
                    {savingEdit ? "저장 중..." : "저장하기"}
                  </Text>
                </TouchableOpacity>
              </View>
            </TouchableOpacity>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── 목표 미설정 넛지 팝업 ──────────────────────────────────────── */}
      <Modal
        visible={goalNudgeVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setGoalNudgeVisible(false)}
      >
        <TouchableOpacity
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.45)",
            justifyContent: "center",
            alignItems: "center",
            padding: 32,
          }}
          activeOpacity={1}
          onPress={() => setGoalNudgeVisible(false)}
        >
          <TouchableOpacity activeOpacity={1}>
            <View
              style={{
                backgroundColor: "#fff",
                borderRadius: 20,
                padding: 24,
                width: "100%",
              }}
            >
              <Text style={{ fontSize: 16, fontWeight: "800", color: Colors.text, marginBottom: 4 }}>
                목표를 설정해보세요
              </Text>
              <Text style={{ fontSize: 13, color: Colors.textMuted, marginBottom: 20 }}>
                수업·매출 진행률을 한눈에 확인할 수 있어요
              </Text>
              <TouchableOpacity
                onPress={() => {
                  setGoalNudgeVisible(false);
                  setPendingPayAfterGoal(true);
                  setGoalSessionsInput("");
                  setGoalRevenueInput("");
                  setGoalModal(true);
                }}
                style={{
                  backgroundColor: Colors.green,
                  borderRadius: 12,
                  paddingVertical: 13,
                  alignItems: "center",
                }}
              >
                <Text style={{ fontSize: 15, fontWeight: "800", color: "#fff" }}>목표 설정하기</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* ── 목표 설정 모달 ──────────────────────────────────────────────── */}
      <Modal
        visible={goalModal}
        transparent
        animationType="fade"
        onRequestClose={() => setGoalModal(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={{ flex: 1, justifyContent: "center", paddingHorizontal: 24 }}
        >
          <TouchableOpacity
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: "rgba(0,0,0,0.5)",
            }}
            activeOpacity={1}
            onPress={() => setGoalModal(false)}
          />
          <View
            style={{
              backgroundColor: "#fff",
              borderRadius: 20,
              padding: 24,
            }}
          >

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ fontSize: 18, fontWeight: "800", color: Colors.text }}>
                  {goalModalMode === "sessions" ? "목표 수업 수정" : goalModalMode === "revenue" ? "목표 매출 수정" : "목표 설정"}
                </Text>
                <View style={{ backgroundColor: Colors.greenLight, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1, borderColor: Colors.green + "44" }}>
                  <Text style={{ fontSize: 11, fontWeight: "700", color: Colors.green }}>월 단위</Text>
                </View>
              </View>
              <TouchableOpacity onPress={() => setGoalModal(false)} style={{ padding: 4 }}>
                <Text style={{ fontSize: 18, color: Colors.textMuted }}>✕</Text>
              </TouchableOpacity>
            </View>
            <Text style={{ fontSize: 13, color: Colors.textMuted, marginBottom: 24 }}>
              매달 1일에 자동으로 초기화돼요
            </Text>

            {/* 목표 수업 수 */}
            {(goalModalMode === "sessions" || goalModalMode === "both") && (
              <>
                <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.textSub, marginBottom: 8 }}>
                  월 목표 수업 수 (회)
                </Text>
                <TextInput
                  value={goalSessionsInput}
                  onChangeText={setGoalSessionsInput}
                  keyboardType="number-pad"
                  placeholder="예: 80"
                  placeholderTextColor={Colors.textMuted}
                  style={{
                    backgroundColor: Colors.bgSub,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: Colors.border,
                    padding: 14,
                    fontSize: 16,
                    color: Colors.text,
                    marginBottom: 24,
                  }}
                />
              </>
            )}

            {/* 목표 매출 */}
            {(goalModalMode === "revenue" || goalModalMode === "both") && (
              <>
                <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.textSub, marginBottom: 8 }}>
                  월 목표 매출 (원)
                </Text>
                <TextInput
                  value={goalRevenueInput}
                  onChangeText={(text) => {
                    const digits = text.replace(/[^0-9]/g, "");
                    setGoalRevenueInput(digits ? Number(digits).toLocaleString() : "");
                  }}
                  keyboardType="number-pad"
                  placeholder="예: 3,000,000"
                  placeholderTextColor={Colors.textMuted}
                  style={{
                    backgroundColor: Colors.bgSub,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: Colors.border,
                    padding: 14,
                    fontSize: 16,
                    color: Colors.text,
                    marginBottom: 24,
                  }}
                />
              </>
            )}

            <TouchableOpacity
              onPress={saveGoals}
              disabled={savingGoal}
              style={{
                backgroundColor: Colors.green,
                borderRadius: 12,
                paddingVertical: 15,
                alignItems: "center",
                opacity: savingGoal ? 0.6 : 1,
              }}
            >
              <Text style={{ color: "#fff", fontSize: 15, fontWeight: "800" }}>
                {savingGoal ? "저장 중..." : "저장하기"}
              </Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── 결제 추가 모달 ──────────────────────────────────────────────── */}
      {payAddModal && (
        <Animated.View
          style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 998, transform: [{ translateX: payAddSlide }] }}
        >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={{ flex: 1, backgroundColor: "#FFFFFF", paddingTop: insets.top }}
        >
          <View style={{ height: 52, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4, borderBottomWidth: 1, borderBottomColor: "#E8EBF0" }}>
            <TouchableOpacity onPress={closePayAddPanel} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ fontSize: 28, color: Colors.green, lineHeight: 32 }}>‹</Text>
            </TouchableOpacity>
            <Text style={{ fontSize: 19, fontWeight: "700", letterSpacing: -0.4, color: Colors.text }}>결제 추가</Text>
          </View>
            <ScrollView
              ref={payScrollRef}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{
                paddingHorizontal: 24,
                paddingTop: 16,
                paddingBottom: 48,
              }}
            >

              {/* 기존 회원 / 신규 회원 탭 */}
              <View
                style={{
                  flexDirection: "row",
                  backgroundColor: Colors.bgSub,
                  borderRadius: 12,
                  padding: 4,
                  marginBottom: 20,
                  borderWidth: 1,
                  borderColor: Colors.border,
                }}
              >
                {(["existing", "new"] as const).map((type) => {
                  const active = payMemberType === type;
                  return (
                    <TouchableOpacity
                      key={type}
                      onPress={() => {
                        setPayMemberType(type);
                        if (type === "existing") {
                          setPayNewName("");
                          setPayNewPhone("");
                        }
                      }}
                      style={{
                        flex: 1,
                        paddingVertical: 9,
                        borderRadius: 9,
                        alignItems: "center",
                        backgroundColor: active ? "#fff" : "transparent",
                        shadowColor: active ? "#000" : "transparent",
                        shadowOpacity: active ? 0.06 : 0,
                        shadowRadius: active ? 4 : 0,
                        elevation: active ? 2 : 0,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: "800",
                          color: active ? Colors.green : Colors.textMuted,
                        }}
                      >
                        {type === "existing" ? "기존 회원" : "신규 회원"}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {payMemberType === "existing" ? (
                <>
                  {/* 기존 연동 회원 선택 */}
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: "700",
                        color: Colors.textSub,
                      }}
                    >
                      회원 선택
                    </Text>
                    {payPtExpiredMembers.length > 0 && (
                      <TouchableOpacity
                        onPress={() => setPayExpiredMode(true)}
                        style={{
                          backgroundColor: "#FEF3C7",
                          borderRadius: 6,
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderWidth: 1,
                          borderColor: "#F59E0B44",
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: "700", color: "#B45309" }}>
                          PT 만료 {payPtExpiredMembers.length}명
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  {/* PT 만료 회원 선택됨 표시 */}
                  {(payPtExpiredMembers.some((m) => m.isManual && m.id === paySelectedManualMember?.id) ||
                    payPtExpiredMembers.some((m) => !m.isManual && m.id === paySelectedMember?.id)) && (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        backgroundColor: "#FEF3C7",
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: "#F59E0B44",
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        marginBottom: 10,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: 8,
                            backgroundColor: "#F59E0B",
                            justifyContent: "center",
                            alignItems: "center",
                          }}
                        >
                          <Text style={{ fontSize: 13, fontWeight: "800", color: "#fff" }}>
                            {(paySelectedManualMember?.name ?? (paySelectedMember as any)?.user?.name ?? "?")[0]}
                          </Text>
                        </View>
                        <View>
                          <Text style={{ fontSize: 14, fontWeight: "700", color: "#92400E" }}>
                            {paySelectedManualMember?.name ?? (paySelectedMember as any)?.user?.name}
                          </Text>
                          <Text style={{ fontSize: 11, color: "#B45309", marginTop: 1 }}>PT 만료 회원 선택됨</Text>
                        </View>
                      </View>
                      <TouchableOpacity
                        onPress={() => {
                          setPaySelectedManualMember(null);
                          setPaySelectedMember(null);
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Text style={{ fontSize: 18, color: "#B45309", fontWeight: "700" }}>×</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                  {/* 검색 */}
                  <TextInput
                    value={payMemberSearch}
                    onChangeText={setPayMemberSearch}
                    placeholder="회원 이름 검색..."
                    placeholderTextColor={Colors.textMuted}
                    style={{
                      backgroundColor: Colors.bgSub,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: Colors.border,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      fontSize: 13,
                      color: Colors.text,
                      marginBottom: 10,
                    }}
                  />
                  {payMembersLoading ? (
                    <View
                      style={{
                        height: 80,
                        justifyContent: "center",
                        alignItems: "center",
                        marginBottom: 20,
                      }}
                    >
                      <ActivityIndicator size="small" color={Colors.green} />
                    </View>
                  ) : (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      keyboardShouldPersistTaps="handled"
                      style={{ marginBottom: 20 }}
                      contentContainerStyle={{
                        gap: 8,
                        paddingRight: 4,
                        alignItems: "flex-start",
                      }}
                    >
                      {payCombinedMembers.filter((m) =>
                        payMemberSearch.trim() === "" || m.name.includes(payMemberSearch.trim())
                      ).map((m) => {
                        const selected = m.isManual
                          ? paySelectedManualMember?.id === m.id
                          : paySelectedMember?.id === m.id;
                        return (
                          <TouchableOpacity
                            key={`${m.isManual ? "manual" : "linked"}-${m.id}`}
                            onPress={() => {
                              if (m.isManual) {
                                setPaySelectedManualMember(paySelectedManualMember?.id === m.id ? null : m.originalManual);
                                setPaySelectedMember(null);
                              } else {
                                setPaySelectedMember(paySelectedMember?.id === m.id ? null : m.originalLinked);
                                setPaySelectedManualMember(null);
                              }
                            }}
                            style={{
                              paddingHorizontal: 14,
                              paddingVertical: 8,
                              borderRadius: 12,
                              borderWidth: 1.5,
                              borderColor: selected
                                ? Colors.green
                                : Colors.border,
                              backgroundColor: selected
                                ? Colors.greenLight
                                : Colors.bgSub,
                              alignItems: "center",
                              minWidth: 68,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 12,
                                fontWeight: "700",
                                color: selected ? Colors.green : Colors.text,
                                marginBottom: 2,
                              }}
                            >
                              {m.name}
                            </Text>
                            <Text
                              style={{
                                fontSize: 11,
                                color: selected ? Colors.green : Colors.textMuted,
                              }}
                            >
                              잔여 {m.ptRemaining}회
                            </Text>
                            {m.isDisconnected && (
                              <Text
                                style={{
                                  fontSize: 10,
                                  color: "#9CA3AF",
                                  marginTop: 1,
                                }}
                              >
                                연결해제
                              </Text>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                      {payCombinedMembers.length === 0 && (
                          <TouchableOpacity
                            onPress={() => {
                              closePayAddPanel();
                              router.push("/(tabs)/trainer/members");
                            }}
                            style={{
                              backgroundColor: Colors.bgSub,
                              borderRadius: 12,
                              borderWidth: 1.5,
                              borderColor: Colors.border,
                              borderStyle: "dashed",
                              paddingHorizontal: 20,
                              paddingVertical: 14,
                              alignItems: "center",
                              gap: 4,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 13,
                                fontWeight: "700",
                                color: Colors.text,
                              }}
                            >
                              등록된 회원이 없어요
                            </Text>
                            <Text
                              style={{
                                fontSize: 12,
                                color: Colors.textMuted,
                                textAlign: "center",
                              }}
                            >
                              회원 관리에서 먼저 추가해주세요
                            </Text>
                            <View
                              style={{
                                marginTop: 6,
                                backgroundColor: Colors.green,
                                borderRadius: 8,
                                paddingHorizontal: 14,
                                paddingVertical: 6,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 12,
                                  fontWeight: "700",
                                  color: "#fff",
                                }}
                              >
                                회원 관리로 이동 →
                              </Text>
                            </View>
                          </TouchableOpacity>
                        )}
                    </ScrollView>
                  )}
                </>
              ) : (
                <>
                  {/* 신규 회원 이름 / 전화번호 */}
                  <Text
                    style={{
                      fontSize: 13,
                      color: Colors.textMuted,
                      marginBottom: 16,
                      lineHeight: 18,
                    }}
                  >
                    앱 미가입 신규 회원을 바로 등록하고 결제까지 한 번에
                    처리해요
                  </Text>
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "700",
                      color: Colors.textSub,
                      marginBottom: 8,
                    }}
                  >
                    이름 *
                  </Text>
                  <TextInput
                    value={payNewName}
                    onChangeText={setPayNewName}
                    placeholder="예: 홍길동"
                    placeholderTextColor={Colors.textMuted}
                    style={{
                      backgroundColor: Colors.bgSub,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: Colors.border,
                      padding: 14,
                      fontSize: 15,
                      color: Colors.text,
                      marginBottom: 14,
                    }}
                  />
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "700",
                      color: Colors.textSub,
                      marginBottom: 8,
                    }}
                  >
                    전화번호 *
                  </Text>
                  <TextInput
                    value={payNewPhone}
                    onChangeText={(text) => {
                      const digits = text.replace(/[^0-9]/g, "").slice(0, 11);
                      let formatted = digits;
                      if (digits.length > 3) formatted = digits.slice(0, 3) + "-" + digits.slice(3);
                      if (digits.length > 7) formatted = digits.slice(0, 3) + "-" + digits.slice(3, 7) + "-" + digits.slice(7);
                      setPayNewPhone(formatted);
                    }}
                    placeholder="예: 010-1234-5678"
                    placeholderTextColor={Colors.textMuted}
                    keyboardType="phone-pad"
                    style={{
                      backgroundColor: Colors.bgSub,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: Colors.border,
                      padding: 14,
                      fontSize: 15,
                      color: Colors.text,
                      marginBottom: 4,
                    }}
                  />
                  <Text style={{ fontSize: 11, color: Colors.textMuted, marginBottom: 14 }}>
                    * 회원 연동 시 전화번호가 일치해야 자동 매칭되므로 정확하게 입력해주세요.
                  </Text>
                </>
              )}

              {/* ── 공통: 수업 수, 금액, 메모 ── */}
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: "700",
                  color: Colors.textSub,
                  marginBottom: 8,
                }}
              >
                PT 수업 수 (회) *
              </Text>
              <TextInput
                value={paySessionsInput}
                onChangeText={setPaySessionsInput}
                keyboardType="number-pad"
                placeholder="예: 20"
                placeholderTextColor={Colors.textMuted}
                style={{
                  backgroundColor: Colors.bgSub,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: Colors.border,
                  padding: 14,
                  fontSize: 16,
                  color: Colors.text,
                  marginBottom: 16,
                }}
              />

              <Text
                style={{
                  fontSize: 13,
                  fontWeight: "700",
                  color: Colors.textSub,
                  marginBottom: 8,
                }}
              >
                결제 금액 (원) *
              </Text>
              <TextInput
                value={payAmountInput}
                onChangeText={(text) => {
                  const digits = text.replace(/[^0-9]/g, "");
                  setPayAmountInput(
                    digits ? Number(digits).toLocaleString() : "",
                  );
                }}
                keyboardType="number-pad"
                placeholder="예: 600,000"
                placeholderTextColor={Colors.textMuted}
                style={{
                  backgroundColor: Colors.bgSub,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: Colors.border,
                  padding: 14,
                  fontSize: 16,
                  color: Colors.text,
                  marginBottom: 16,
                }}
              />

              <Text
                style={{
                  fontSize: 13,
                  fontWeight: "700",
                  color: Colors.textSub,
                  marginBottom: 4,
                }}
              >
                결제 날짜
              </Text>
              <TextInput
                value={payContractDateInput}
                onChangeText={(text) => {
                  const digits = text.replace(/[^0-9]/g, "");
                  let formatted = digits;
                  if (digits.length >= 5)
                    formatted = digits.slice(0, 4) + "-" + digits.slice(4);
                  if (digits.length >= 7)
                    formatted =
                      digits.slice(0, 4) +
                      "-" +
                      digits.slice(4, 6) +
                      "-" +
                      digits.slice(6, 8);
                  setPayContractDateInput(formatted);
                }}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={Colors.textMuted}
                keyboardType="numeric"
                style={{
                  backgroundColor: Colors.bgSub,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: Colors.border,
                  padding: 14,
                  fontSize: 15,
                  color: Colors.text,
                  marginBottom: 16,
                }}
              />

              <Text
                style={{
                  fontSize: 13,
                  fontWeight: "700",
                  color: Colors.textSub,
                  marginBottom: 8,
                }}
              >
                메모 (선택)
              </Text>
              <TextInput
                value={payMemoInput}
                onChangeText={setPayMemoInput}
                onFocus={() => setTimeout(() => payScrollRef.current?.scrollToEnd({ animated: true }), 150)}
                placeholder="결제 관련 메모를 입력해주세요"
                placeholderTextColor={Colors.textMuted}
                multiline
                style={{
                  backgroundColor: Colors.bgSub,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: Colors.border,
                  padding: 14,
                  fontSize: 14,
                  color: Colors.text,
                  marginBottom: 24,
                  minHeight: 66,
                  textAlignVertical: "top",
                }}
              />

              <TouchableOpacity
                onPress={
                  payMemberType === "existing"
                    ? addPayment
                    : addNewMemberPayment
                }
                disabled={addingPay}
                style={{
                  backgroundColor: Colors.green,
                  borderRadius: 12,
                  paddingVertical: 15,
                  alignItems: "center",
                  opacity: addingPay ? 0.6 : 1,
                }}
              >
                <Text
                  style={{ color: "#fff", fontSize: 15, fontWeight: "800" }}
                >
                  {addingPay ? "추가 중..." : "결제 추가하기"}
                </Text>
              </TouchableOpacity>
            </ScrollView>
        </KeyboardAvoidingView>

        {/* ── PT 만료 회원 팝업 (payAddModal 내부 오버레이) ── */}
        {payExpiredMode && (
          <TouchableOpacity
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", alignItems: "center", paddingHorizontal: 28 }}
            activeOpacity={1}
            onPress={() => setPayExpiredMode(false)}
          >
            <TouchableOpacity
              activeOpacity={1}
              style={{ backgroundColor: "#fff", borderRadius: 20, padding: 20, width: "100%" }}
              onPress={() => {}}
            >
              <Text style={{ fontSize: 16, fontWeight: "800", color: Colors.text, marginBottom: 4 }}>PT 만료 회원</Text>
              <Text style={{ fontSize: 12, color: Colors.textMuted, marginBottom: 16 }}>회원을 선택하면 결제 모달에 자동으로 세팅돼요</Text>
              {payPtExpiredMembers.length === 0 ? (
                <Text style={{ fontSize: 13, color: Colors.textMuted, textAlign: "center", paddingVertical: 20 }}>PT 만료 회원이 없어요</Text>
              ) : (
                payPtExpiredMembers.map((m) => (
                  <TouchableOpacity
                    key={`exp-${m.isManual ? "manual" : "linked"}-${m.id}`}
                    onPress={() => {
                      if (m.isManual) {
                        setPaySelectedManualMember(m.originalManual);
                        setPaySelectedMember(null);
                      } else {
                        setPaySelectedMember(m.originalLinked);
                        setPaySelectedManualMember(null);
                      }
                      setPayExpiredMode(false);
                    }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      paddingVertical: 10,
                      paddingHorizontal: 12,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: Colors.border,
                      marginBottom: 6,
                      backgroundColor: Colors.bgSub,
                    }}
                  >
                    <View style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: "#D1D5DB", justifyContent: "center", alignItems: "center", marginRight: 10 }}>
                      <Text style={{ fontSize: 13, fontWeight: "800", color: "#fff" }}>{m.name[0]}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14, fontWeight: "700", color: Colors.text }}>{m.name}</Text>
                      <Text style={{ fontSize: 11, color: Colors.textMuted, marginTop: 1 }}>
                        {m.isManual ? "미연동 · PT 만료" : "연동 · PT 만료"}
                      </Text>
                    </View>
                    <View style={{ backgroundColor: "#FEF3C7", borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3, borderWidth: 1, borderColor: "#F59E0B44" }}>
                      <Text style={{ fontSize: 11, fontWeight: "700", color: "#B45309" }}>선택</Text>
                    </View>
                  </TouchableOpacity>
                ))
              )}
              <TouchableOpacity
                onPress={() => setPayExpiredMode(false)}
                style={{ marginTop: 8, alignItems: "center", paddingVertical: 10 }}
              >
                <Text style={{ fontSize: 14, color: Colors.textMuted, fontWeight: "600" }}>닫기</Text>
              </TouchableOpacity>
            </TouchableOpacity>
          </TouchableOpacity>
        )}
        </Animated.View>
      )}

      {/* 수업 처리 모달 */}
      <Modal
        visible={actionModal.visible}
        transparent
        animationType="fade"
        onRequestClose={() => setActionModal({ visible: false, item: null })}
      >
        <TouchableOpacity
          style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", alignItems: "center", paddingHorizontal: 24 }}
          activeOpacity={1}
          onPress={() => setActionModal({ visible: false, item: null })}
        >
          <TouchableOpacity activeOpacity={1} style={{ width: "100%" }}>
            <View
              style={{
                backgroundColor: "#fff",
                borderRadius: 20,
                padding: 24,
              }}
            >
              {/* 헤더 */}
              <Text style={{ fontSize: 17, fontWeight: "800", color: Colors.text, marginBottom: 2 }}>
                {actionModal.item?.memberName}님 수업
              </Text>
              <Text style={{ fontSize: 13, color: Colors.textMuted, marginBottom: 20 }}>
                {actionModal.item?.time}
              </Text>

              {/* 완료/노쇼/취소 버튼 가로 배치 */}
              <View style={{ flexDirection: "row", gap: 6, marginBottom: 8 }}>
                <TouchableOpacity
                  onPress={() => {
                    Alert.alert("수업 완료", `${actionModal.item?.memberName}님 수업을 완료 처리할까요?`, [
                      { text: "아니요", style: "cancel" },
                      { text: "완료", onPress: async () => {
                        const jwt = await AsyncStorage.getItem("jwt");
                        await fetch(`${API_URL}/api/schedule/${actionModal.item?.scheduleId}/complete`, {
                          method: "PATCH",
                          headers: { Authorization: `Bearer ${jwt}` },
                        });
                        setActionModal({ visible: false, item: null });
                        fetchHome();
                        Alert.alert("완료", "수업이 완료 처리됐어요.");
                      }},
                    ]);
                  }}
                  style={{
                    flex: 1,
                    backgroundColor: Colors.blueBg,
                    borderRadius: 10,
                    paddingVertical: 10,
                    alignItems: "center",
                    borderWidth: 1,
                    borderColor: Colors.blue + "55",
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.blue }}>완료</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={() => {
                    Alert.alert("노쇼 처리", `${actionModal.item?.memberName}님을 노쇼 처리할까요?\nPT 횟수가 차감돼요.`, [
                      { text: "아니요", style: "cancel" },
                      { text: "노쇼", style: "destructive", onPress: async () => {
                        const jwt = await AsyncStorage.getItem("jwt");
                        await fetch(`${API_URL}/api/schedule/${actionModal.item?.scheduleId}/no-show`, {
                          method: "PATCH",
                          headers: { Authorization: `Bearer ${jwt}` },
                        });
                        setActionModal({ visible: false, item: null });
                        fetchHome();
                        Alert.alert("완료", "노쇼 처리됐어요.");
                      }},
                    ]);
                  }}
                  style={{
                    flex: 1,
                    backgroundColor: "#F3F4F6",
                    borderRadius: 10,
                    paddingVertical: 10,
                    alignItems: "center",
                    borderWidth: 1,
                    borderColor: "#D1D5DB",
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: "700", color: "#6B7280" }}>노쇼</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={() => {
                    Alert.alert("수업 취소", `${actionModal.item?.memberName}님 수업을 취소할까요?`, [
                      { text: "아니요", style: "cancel" },
                      { text: "취소", style: "destructive", onPress: async () => {
                        const jwt = await AsyncStorage.getItem("jwt");
                        await fetch(`${API_URL}/api/schedule/${actionModal.item?.scheduleId}`, {
                          method: "DELETE",
                          headers: { Authorization: `Bearer ${jwt}` },
                        });
                        setActionModal({ visible: false, item: null });
                        fetchHome();
                        Alert.alert("완료", "수업이 취소됐어요.");
                      }},
                    ]);
                  }}
                  style={{
                    flex: 1,
                    backgroundColor: Colors.redBg,
                    borderRadius: 10,
                    paddingVertical: 10,
                    alignItems: "center",
                    borderWidth: 1,
                    borderColor: Colors.red + "44",
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: "700", color: Colors.red }}>취소</Text>
                </TouchableOpacity>
              </View>

              {/* 닫기 */}
              <TouchableOpacity
                onPress={() => setActionModal({ visible: false, item: null })}
                style={{
                  backgroundColor: Colors.bgSub,
                  borderRadius: 10,
                  paddingVertical: 10,
                  alignItems: "center",
                  borderWidth: 1,
                  borderColor: Colors.border,
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: "600", color: Colors.textMuted }}>닫기</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* 초대 모달 */}
      <Modal
        visible={inviteVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setInviteVisible(false)}
      >
        <TouchableOpacity
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.4)",
            justifyContent: "flex-end",
          }}
          activeOpacity={1}
          onPress={() => setInviteVisible(false)}
        >
          <TouchableOpacity activeOpacity={1}>
            <View
              style={{
                backgroundColor: "#fff",
                borderTopLeftRadius: 24,
                borderTopRightRadius: 24,
                padding: 28,
                paddingBottom: Math.max(insets.bottom, 28),
              }}
            >
              <GestureDetector gesture={inviteDragGesture}>
                <TouchableOpacity
                  onPress={() => setInviteVisible(false)}
                  activeOpacity={0.8}
                  style={{
                    alignItems: "center",
                    paddingBottom: 12,
                    marginTop: -8,
                  }}
                >
                  <View
                    style={{
                      width: 40,
                      height: 4,
                      backgroundColor: Colors.border,
                      borderRadius: 99,
                    }}
                  />
                </TouchableOpacity>
              </GestureDetector>
              <Text
                style={{
                  fontSize: 18,
                  fontWeight: "800",
                  color: Colors.text,
                  marginBottom: 6,
                }}
              >
                회원 초대하기 🔗
              </Text>
              <Text
                style={{
                  fontSize: 13,
                  color: Colors.textMuted,
                  marginBottom: 24,
                }}
              >
                아래 코드를 회원에게 공유하면 자동으로 연결돼요
              </Text>
              <View
                style={{
                  backgroundColor: Colors.bgSub,
                  borderRadius: 14,
                  padding: 20,
                  alignItems: "center",
                  borderWidth: 1,
                  borderColor: Colors.border,
                  marginBottom: 20,
                }}
              >
                <Text
                  style={{
                    fontSize: 13,
                    color: Colors.textMuted,
                    marginBottom: 6,
                  }}
                >
                  🔑 내 트레이너 코드
                </Text>
                <Text
                  style={{
                    fontSize: 32,
                    fontWeight: "900",
                    color: Colors.green,
                    letterSpacing: 4,
                  }}
                >
                  {data?.trainerCode ?? "-"}
                </Text>
              </View>
              <TouchableOpacity
                onPress={handleKakaoShare}
                style={{
                  backgroundColor: "#FEE500",
                  borderRadius: 12,
                  paddingVertical: 14,
                  alignItems: "center",
                  marginBottom: 10,
                }}
              >
                <Text
                  style={{ fontSize: 15, fontWeight: "700", color: "#3C1E1E" }}
                >
                  카카오톡으로 공유하기
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleCopy}
                style={{
                  backgroundColor: Colors.bgSub,
                  borderRadius: 12,
                  paddingVertical: 14,
                  alignItems: "center",
                  borderWidth: 1,
                  borderColor: Colors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 15,
                    fontWeight: "700",
                    color: Colors.text,
                  }}
                >
                  코드 복사하기
                </Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
      {/* ── 무료체험 구독 안내 팝업 ─────────────────────────────────────────── */}
      <Modal visible={trialNoticeVisible} transparent animationType="fade" onRequestClose={() => setTrialNoticeVisible(false)}>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", alignItems: "center", paddingHorizontal: 32 }}>
          <View style={{ backgroundColor: "#fff", borderRadius: 20, padding: 28, width: "100%" }}>
            <Text style={{ fontSize: 18, fontWeight: "900", color: Colors.text, marginBottom: 8, textAlign: "center" }}>
              지금 구독하기
            </Text>
            {data?.trialEndDate && (() => {
              const trialEnd = new Date(data.trialEndDate!);
              const billingStart = new Date(trialEnd);
              billingStart.setDate(billingStart.getDate() + 1);
              const fmt = (d: Date) => `${d.getMonth() + 1}월 ${d.getDate()}일`;
              return (
                <View style={{ backgroundColor: Colors.greenLight, borderRadius: 12, padding: 16, marginBottom: 20 }}>
                  <Text style={{ fontSize: 13, color: Colors.textSub, lineHeight: 22, textAlign: "center" }}>
                    <Text style={{ fontWeight: "800", color: Colors.green }}>{fmt(trialEnd)}</Text>
                    {"까지 무료체험이 제공됩니다.\n이후 "}
                    <Text style={{ fontWeight: "800", color: Colors.green }}>{fmt(billingStart)}</Text>
                    {"부터 구독이 자동 시작되며\n언제든 해지할 수 있어요."}
                  </Text>
                </View>
              );
            })()}
            <TouchableOpacity
              onPress={() => {
                setTrialNoticeVisible(false);
                if (pendingPurchase) pendingPurchase();
              }}
              style={{ backgroundColor: Colors.green, borderRadius: 12, paddingVertical: 14, alignItems: "center", marginBottom: 10 }}
            >
              <Text style={{ fontSize: 15, fontWeight: "800", color: "#fff" }}>구독 시작하기</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setTrialNoticeVisible(false)} style={{ alignItems: "center", paddingVertical: 8 }}>
              <Text style={{ fontSize: 14, color: Colors.textMuted }}>취소</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* 전체 공지 모달 */}
      <Modal visible={allNoticeVisible} transparent animationType="slide" onRequestClose={() => setAllNoticeVisible(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1 }}>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "flex-end" }}>
          <View style={{ backgroundColor: "#fff", borderRadius: 20, padding: 24, paddingBottom: 40 }}>
            <Text style={{ fontSize: 17, fontWeight: "900", color: Colors.text, marginBottom: 4 }}>전체 공지</Text>
            <Text style={{ fontSize: 13, color: Colors.textMuted, marginBottom: 16 }}>모든 회원의 공지사항에 표시돼요.</Text>
            <TextInput
              value={allNoticeContent}
              onChangeText={setAllNoticeContent}
              placeholder="공지 내용을 입력하세요..."
              placeholderTextColor={Colors.textMuted}
              multiline
              style={{
                borderWidth: 1,
                borderColor: Colors.border,
                borderRadius: 12,
                padding: 14,
                fontSize: 14,
                color: Colors.text,
                minHeight: 120,
                textAlignVertical: "top",
                marginBottom: 16,
              }}
            />
            <TouchableOpacity
              onPress={sendAllNotice}
              disabled={allNoticeSending || !allNoticeContent.trim()}
              style={{
                backgroundColor: allNoticeContent.trim() ? Colors.green : Colors.border,
                borderRadius: 12,
                paddingVertical: 14,
                alignItems: "center",
                marginBottom: 10,
              }}
            >
              <Text style={{ fontSize: 15, fontWeight: "800", color: "#fff" }}>
                {allNoticeSending ? "전송 중..." : "전체 공지 보내기"}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => { setAllNoticeVisible(false); setAllNoticeContent(""); }} style={{ alignItems: "center", paddingVertical: 8 }}>
              <Text style={{ fontSize: 14, color: Colors.textMuted }}>취소</Text>
            </TouchableOpacity>
          </View>
        </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── 결제 바텀시트 ──────────────────────────────────────────────────────
          TODO: 실제 결제 연동 시 각 버튼 onPress에 아래 연동 추가
          - 애플 인앱결제: react-native-iap 라이브러리 사용
          - 카카오페이: 카카오페이 SDK 또는 웹뷰 연동
          - 토스페이먼츠: 토스페이먼츠 SDK 연동
          현재는 UI만 구현된 상태 (Alert으로 준비 중 표시)
      ──────────────────────────────────────────────────────────────────────── */}
      <Modal
        visible={paymentVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPaymentVisible(false)}
      >
        <TouchableOpacity
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.4)",
            justifyContent: "flex-end",
          }}
          activeOpacity={1}
          onPress={() => setPaymentVisible(false)}
        >
          <GestureDetector
            gesture={Gesture.Pan().runOnJS(true).onEnd((e) => {
              if (e.translationY > 80) setPaymentVisible(false);
            })}
          >
            <View
              onStartShouldSetResponder={() => true}
              style={{
                backgroundColor: "#fff",
                borderTopLeftRadius: 24,
                borderTopRightRadius: 24,
                padding: 28,
                paddingBottom: Math.max(insets.bottom, 28),
              }}
            >
              {/* 핸들 바 */}
              <View
                style={{
                  width: 40,
                  height: 4,
                  backgroundColor: Colors.border,
                  borderRadius: 99,
                  alignSelf: "center",
                  marginBottom: 20,
                }}
              />

              <Text
                style={{
                  fontSize: 20,
                  fontWeight: "800",
                  color: Colors.text,
                  marginBottom: 20,
                }}
              >
                PRO에서는 회원 수 제한 없이 관리할 수 있습니다.
              </Text>
              <Text style={{ fontSize: 14, color: Colors.textSub, marginBottom: 14 }}>
                1개월 무료 체험을 시작해보세요.
              </Text>

              <View
                style={{
                  borderRadius: 16,
                  padding: 14,
                  borderWidth: 1.5,
                  borderColor: Colors.green + "55",
                  backgroundColor: Colors.greenLight,
                  marginBottom: 14,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 18,
                      fontWeight: "900",
                      color: Colors.green,
                    }}
                  >
                    PRO
                  </Text>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "flex-end",
                      gap: 2,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 26,
                        fontWeight: "900",
                        color: Colors.green,
                      }}
                    >
                      14,900
                    </Text>
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: "700",
                        color: Colors.green,
                        marginBottom: 3,
                      }}
                    >
                      원/월
                    </Text>
                  </View>
                </View>
                <Text style={{ fontSize: 13, color: Colors.textSub, lineHeight: 20, marginBottom: 10 }}>
                  {"✓ 회원 무제한 관리\n   PRO로 업그레이드해서 회원 수 제한 없이\n   모든 회원을 관리할 수 있어요."}
                </Text>
                <TouchableOpacity
                  onPress={async () => {
                    const doPurchase = async () => {
                      try {
                        if (
                          !Purchases ||
                          typeof Purchases.getOfferings !== "function"
                        ) {
                          Alert.alert("오류", "결제 모듈을 불러오지 못했어요.");
                          return;
                        }
                        const offerings = await Purchases.getOfferings();
                        const current = offerings?.current;
                        const pkg =
                          current?.monthly ??
                          current?.availablePackages?.find((p: any) => p.identifier === "$rc_monthly") ??
                          current?.availablePackages?.[0];
                        if (!pkg) {
                          Alert.alert("오류", "구독 상품을 불러오지 못했어요.");
                          return;
                        }
                        await Purchases.purchasePackage(pkg);
                        setPaymentVisible(false);
                        Alert.alert("구독 완료!", "PRO 플랜이 활성화됐어요.");
                        setTimeout(() => fetchHome(), 3000);
                      } catch (e: any) {
                        if (!e.userCancelled)
                          Alert.alert(
                            "결제 실패",
                            e.message ?? "다시 시도해주세요.",
                          );
                      }
                    };

                    if (data?.trialEndDate) {
                      setPendingPurchase(() => doPurchase);
                      setPaymentVisible(false);
                      setTimeout(() => setTrialNoticeVisible(true), 400);
                    } else {
                      await doPurchase();
                    }
                  }}
                  style={{
                    marginTop: 16,
                    backgroundColor: Colors.green,
                    borderRadius: 12,
                    paddingVertical: 14,
                    alignItems: "center",
                  }}
                >
                  <Text
                    style={{ color: "#fff", fontSize: 15, fontWeight: "800" }}
                  >
                    시작하기
                  </Text>
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                onPress={async () => {
                  try {
                    const customerInfo = await Purchases.restorePurchases();
                    if (customerInfo.entitlements.active["FitLogApp Pro"]) {
                      setPaymentVisible(false);
                      Alert.alert("복원 완료", "구독이 복원됐어요.");
                      setTimeout(() => fetchHome(), 2000);
                    } else {
                      Alert.alert("복원 없음", "복원할 구독이 없어요.");
                    }
                  } catch (e: any) {
                    Alert.alert("오류", e?.message ?? "복원에 실패했어요.");
                  }
                }}
              >
                <Text
                  style={{
                    textAlign: "center",
                    fontSize: 14,
                    color: Colors.textMuted,
                  }}
                >
                  구독 복원하기
                </Text>
              </TouchableOpacity>
              <Text style={{ textAlign: "center", fontSize: 11, color: Colors.textMuted, lineHeight: 17, marginTop: 20, marginBottom: 4 }}>
                {Platform.OS === "ios"
                  ? "구독은 매월 자동 갱신되며, 다음 결제일 24시간 전까지\nApple ID 설정 > 구독에서 취소할 수 있습니다.\n환불은 Apple 정책에 따릅니다."
                  : "구독은 매월 자동 갱신되며, 다음 결제일 24시간 전까지\nGoogle Play에서 취소할 수 있습니다.\n환불은 Google Play 정책에 따릅니다."}
              </Text>
              <TouchableOpacity
                style={{ marginTop: 8 }}
                onPress={() => setPaymentVisible(false)}
              >
                <Text
                  style={{
                    textAlign: "center",
                    fontSize: 14,
                    color: Colors.textMuted,
                  }}
                >
                  나중에 할게요
                </Text>
              </TouchableOpacity>
            </View>
          </GestureDetector>
        </TouchableOpacity>
      </Modal>

      {/* 이벤트 팝업 */}
      <Modal
        visible={eventPopupVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setEventPopupVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "center", alignItems: "center", paddingHorizontal: 24 }}>
          <View style={{ width: Dimensions.get("window").width * 0.82, borderRadius: 16, overflow: "hidden", backgroundColor: "#fff" }}>
            <Image
              source={require("../../../assets/images/event_starbucks.png")}
              style={{ width: "100%", height: Dimensions.get("window").height * 0.62 }}
              resizeMode="contain"
            />
            <View style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: "#E5E7EB" }}>
              <TouchableOpacity
                onPress={async () => {
                  const today = new Date().toISOString().slice(0, 10);
                  await AsyncStorage.setItem("event_popup_dismissed", today);
                  setEventPopupVisible(false);
                }}
                style={{ flex: 1, paddingVertical: 14, alignItems: "center", borderRightWidth: 1, borderRightColor: "#E5E7EB" }}
              >
                <Text style={{ fontSize: 14, color: Colors.textMuted, fontWeight: "600" }}>오늘 그만 보기</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setEventPopupVisible(false)}
                style={{ flex: 1, paddingVertical: 14, alignItems: "center" }}
              >
                <Text style={{ fontSize: 14, color: Colors.text, fontWeight: "700" }}>닫기</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

    </>
  );
}


function SummaryCard({
  value,
  label,
  color,
  pct,
}: {
  value: string;
  label: string;
  color: string;
  pct: number;
}) {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: Colors.bgSub,
        borderRadius: 14,
        padding: 16,
        borderLeftWidth: 3,
        borderLeftColor: color,
        borderWidth: 1,
        borderColor: Colors.border,
      }}
    >
      <Text style={{ fontSize: 28, fontWeight: "800", color, marginBottom: 2 }}>
        {value}
      </Text>
      <Text style={{ fontSize: 13, color: Colors.textMuted, marginBottom: 8 }}>
        {label}
      </Text>
      <ProgressBar pct={pct} color={color} />
    </View>
  );
}

function ProgressBar({ pct, color }: { pct: number; color: string }) {
  return (
    <View
      style={{ backgroundColor: Colors.border, borderRadius: 99, height: 5 }}
    >
      <View
        style={{
          width: `${Math.min(pct, 100)}%` as any,
          height: 5,
          backgroundColor: color,
          borderRadius: 99,
        }}
      />
    </View>
  );
}

function AttendanceCard({ todayPtList }: { todayPtList: TodayPt[] }) {
  const now = new Date();
  const total = todayPtList.length;
  const completed = todayPtList.filter((item) => item.completed).length;
  const noShow = todayPtList.filter((item) => item.isNoShow).length;
  const attendancePct = total > 0 ? Math.round((completed / total) * 100) : 0;
  if (total === 0) return null;
  return (
    <View
      style={{
        backgroundColor: Colors.bgSub,
        borderRadius: 14,
        padding: 16,
        borderWidth: 1,
        borderColor: Colors.border,
        marginBottom: 20,
        borderLeftWidth: 3,
        borderLeftColor: Colors.green,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 10,
        }}
      >
        <Text
          style={{ fontSize: 13, color: Colors.textMuted, fontWeight: "700" }}
        >
          하루 출석률
        </Text>
        <Text style={{ fontSize: 22, fontWeight: "800", color: Colors.green }}>
          {attendancePct}%
        </Text>
      </View>
      <ProgressBar pct={attendancePct} color={Colors.green} />
      <View style={{ flexDirection: "row", gap: 16, marginTop: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: Colors.green,
            }}
          />
          <Text style={{ fontSize: 12, color: Colors.textMuted }}>
            출석 {completed}명
          </Text>
        </View>
        {noShow > 0 && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: "#EF4444",
              }}
            />
            <Text style={{ fontSize: 12, color: "#EF4444", fontWeight: "700" }}>
              노쇼 {noShow}명
            </Text>
          </View>
        )}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: Colors.blue,
            }}
          />
          <Text style={{ fontSize: 12, color: Colors.textMuted }}>
            전체 {total}명
          </Text>
        </View>
      </View>
    </View>
  );
}

function SectionTitle({ title }: { title: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        marginBottom: 12,
        marginTop: 4,
      }}
    >
      <View
        style={{
          width: 3,
          height: 16,
          backgroundColor: Colors.green,
          borderRadius: 2,
        }}
      />
      <Text style={{ fontSize: 15, fontWeight: "700", color: Colors.text }}>
        {title}
      </Text>
    </View>
  );
}
