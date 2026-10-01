// Verilated -*- C++ -*-
// DESCRIPTION: Verilator output: Design implementation internals
// See Vtb_smoke.h for the primary calling header

#include "Vtb_smoke__pch.h"

VlCoroutine Vtb_smoke___024root___eval_initial__TOP__Vtiming__0(Vtb_smoke___024root* vlSelf);
VlCoroutine Vtb_smoke___024root___eval_initial__TOP__Vtiming__1(Vtb_smoke___024root* vlSelf);

void Vtb_smoke___024root___eval_initial(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_initial\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Body
    Vtb_smoke___024root___eval_initial__TOP__Vtiming__0(vlSelf);
    Vtb_smoke___024root___eval_initial__TOP__Vtiming__1(vlSelf);
}

void Vtb_smoke___024root____VbeforeTrig_he28a119d__0(Vtb_smoke___024root* vlSelf, const char* __VeventDescription);
void Vtb_smoke___024root____VbeforeTrig_he28a11dc__0(Vtb_smoke___024root* vlSelf, const char* __VeventDescription);

VlCoroutine Vtb_smoke___024root___eval_initial__TOP__Vtiming__0(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_initial__TOP__Vtiming__0\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Locals
    IData/*31:0*/ tb_smoke__DOT__unnamedblk1_1__DOT____Vrepeat0;
    tb_smoke__DOT__unnamedblk1_1__DOT____Vrepeat0 = 0;
    IData/*31:0*/ tb_smoke__DOT__unnamedblk1_2__DOT____Vrepeat1;
    tb_smoke__DOT__unnamedblk1_2__DOT____Vrepeat1 = 0;
    // Body
    tb_smoke__DOT__unnamedblk1_1__DOT____Vrepeat0 = 2U;
    while (VL_LTS_III(32, 0U, tb_smoke__DOT__unnamedblk1_1__DOT____Vrepeat0)) {
        Vtb_smoke___024root____VbeforeTrig_he28a119d__0(vlSelf, 
                                                        "@(negedge tb_smoke.clk)");
        co_await vlSelfRef.__VtrigSched_he28a119d__0.trigger(0U, 
                                                             nullptr, 
                                                             "@(negedge tb_smoke.clk)", 
                                                             "sim\\tb_smoke.sv", 
                                                             7);
        tb_smoke__DOT__unnamedblk1_1__DOT____Vrepeat0 
            = (tb_smoke__DOT__unnamedblk1_1__DOT____Vrepeat0 
               - (IData)(1U));
    }
    vlSelfRef.tb_smoke__DOT__rst_n = 1U;
    tb_smoke__DOT__unnamedblk1_2__DOT____Vrepeat1 = 0x00000014U;
    while (VL_LTS_III(32, 0U, tb_smoke__DOT__unnamedblk1_2__DOT____Vrepeat1)) {
        Vtb_smoke___024root____VbeforeTrig_he28a11dc__0(vlSelf, 
                                                        "@(posedge tb_smoke.clk)");
        co_await vlSelfRef.__VtrigSched_he28a11dc__0.trigger(0U, 
                                                             nullptr, 
                                                             "@(posedge tb_smoke.clk)", 
                                                             "sim\\tb_smoke.sv", 
                                                             8);
        tb_smoke__DOT__unnamedblk1_2__DOT____Vrepeat1 
            = (tb_smoke__DOT__unnamedblk1_2__DOT____Vrepeat1 
               - (IData)(1U));
    }
    VL_WRITEF_NX("SMOKE PASS dout=%0d\n",1, '#',8,vlSelfRef.tb_smoke__DOT__duv__DOT__fifo_out);
    VL_FINISH_MT("sim\\tb_smoke.sv", 10, "");
    co_return;
}

VlCoroutine Vtb_smoke___024root___eval_initial__TOP__Vtiming__1(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_initial__TOP__Vtiming__1\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Body
    while (VL_LIKELY(!vlSymsp->_vm_contextp__->gotFinish())) {
        co_await vlSelfRef.__VdlySched.delay(5ULL, 
                                             nullptr, 
                                             "sim\\tb_smoke.sv", 
                                             4);
        vlSelfRef.tb_smoke__DOT__clk = (1U & (~ (IData)(vlSelfRef.tb_smoke__DOT__clk)));
    }
    co_return;
}

bool Vtb_smoke___024root___trigger_anySet__act(const VlUnpacked<QData/*63:0*/, 1> &in) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___trigger_anySet__act\n"); );
    // Locals
    IData/*31:0*/ n;
    // Body
    n = 0U;
    do {
        if (in[n]) {
            return (1U);
        }
        n = ((IData)(1U) + n);
    } while ((1U > n));
    return (0U);
}

void Vtb_smoke___024root___timing_ready(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___timing_ready\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Body
    if ((4ULL & vlSelfRef.__VactTriggered[0U])) {
        vlSelfRef.__VtrigSched_he28a119d__0.ready("@(negedge tb_smoke.clk)");
    }
    if ((1ULL & vlSelfRef.__VactTriggered[0U])) {
        vlSelfRef.__VtrigSched_he28a11dc__0.ready("@(posedge tb_smoke.clk)");
    }
}

void Vtb_smoke___024root___timing_resume(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___timing_resume\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Body
    vlSelfRef.__VtrigSched_he28a119d__0.moveToResumeQueue(
                                                          "@(negedge tb_smoke.clk)");
    vlSelfRef.__VtrigSched_he28a11dc__0.moveToResumeQueue(
                                                          "@(posedge tb_smoke.clk)");
    vlSelfRef.__VtrigSched_he28a119d__0.resume("@(negedge tb_smoke.clk)");
    vlSelfRef.__VtrigSched_he28a11dc__0.resume("@(posedge tb_smoke.clk)");
    if ((8ULL & vlSelfRef.__VactTriggered[0U])) {
        vlSelfRef.__VdlySched.resume();
    }
}

void Vtb_smoke___024root___trigger_orInto__act_vec_vec(VlUnpacked<QData/*63:0*/, 1> &out, const VlUnpacked<QData/*63:0*/, 1> &in) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___trigger_orInto__act_vec_vec\n"); );
    // Locals
    IData/*31:0*/ n;
    // Body
    n = 0U;
    do {
        out[n] = (out[n] | in[n]);
        n = ((IData)(1U) + n);
    } while ((0U >= n));
}

#ifdef VL_DEBUG
VL_ATTR_COLD void Vtb_smoke___024root___dump_triggers__act(const VlUnpacked<QData/*63:0*/, 1> &triggers, const std::string &tag);
#endif  // VL_DEBUG

bool Vtb_smoke___024root___eval_phase__act(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_phase__act\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Locals
    CData/*0:0*/ __VactExecute;
    // Body
    {
        // Inlined CFunc: _eval_triggers_vec__act
        vlSelfRef.__VactTriggered[0U] = (QData)((IData)(
                                                        (((vlSelfRef.__VdlySched.awaitingCurrentTime() 
                                                           << 3U) 
                                                          | (((~ (IData)(vlSelfRef.tb_smoke__DOT__clk)) 
                                                              & (IData)(vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0)) 
                                                             << 2U)) 
                                                         | ((((~ (IData)(vlSelfRef.tb_smoke__DOT__rst_n)) 
                                                              & (IData)(vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__rst_n__0)) 
                                                             << 1U) 
                                                            | ((IData)(vlSelfRef.tb_smoke__DOT__clk) 
                                                               & (~ (IData)(vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0)))))));
        vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0 
            = vlSelfRef.tb_smoke__DOT__clk;
        vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__rst_n__0 
            = vlSelfRef.tb_smoke__DOT__rst_n;
    }
    Vtb_smoke___024root___timing_ready(vlSelf);
    Vtb_smoke___024root___trigger_orInto__act_vec_vec(vlSelfRef.__VactTriggered, vlSelfRef.__VactTriggeredAcc);
#ifdef VL_DEBUG
    if (VL_UNLIKELY(vlSymsp->_vm_contextp__->debug())) {
        Vtb_smoke___024root___dump_triggers__act(vlSelfRef.__VactTriggered, "act"s);
    }
#endif
    Vtb_smoke___024root___trigger_orInto__act_vec_vec(vlSelfRef.__VnbaTriggered, vlSelfRef.__VactTriggered);
    __VactExecute = Vtb_smoke___024root___trigger_anySet__act(vlSelfRef.__VactTriggered);
    if (__VactExecute) {
        vlSelfRef.__VactTriggeredAcc.fill(0ULL);
        Vtb_smoke___024root___timing_resume(vlSelf);
    }
    return (__VactExecute);
}

bool Vtb_smoke___024root___eval_phase__inact(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_phase__inact\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Locals
    CData/*0:0*/ __VinactExecute;
    // Body
    __VinactExecute = vlSelfRef.__VdlySched.awaitingZeroDelay();
    if (__VinactExecute) {
        VL_FATAL_MT("sim\\tb_smoke.sv", 1, "", "ZERODLY: Design Verilated with '--no-sched-zero-delay', but #0 delay executed at runtime");
    }
    return (__VinactExecute);
}

void Vtb_smoke___024root___trigger_clear__act(VlUnpacked<QData/*63:0*/, 1> &out) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___trigger_clear__act\n"); );
    // Locals
    IData/*31:0*/ n;
    // Body
    n = 0U;
    do {
        out[n] = 0ULL;
        n = ((IData)(1U) + n);
    } while ((1U > n));
}

bool Vtb_smoke___024root___eval_phase__nba(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_phase__nba\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Locals
    CData/*0:0*/ __VnbaExecute;
    // Body
    __VnbaExecute = Vtb_smoke___024root___trigger_anySet__act(vlSelfRef.__VnbaTriggered);
    if (__VnbaExecute) {
        {
            // Inlined CFunc: _eval_nba
            if ((3ULL & vlSelfRef.__VnbaTriggered[0U])) {
                {
                    // Inlined CFunc: _nba_sequent__TOP__0
                    CData/*7:0*/ __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlyVal__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0;
                    __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlyVal__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0 = 0;
                    CData/*1:0*/ __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlyDim0__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0;
                    __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlyDim0__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0 = 0;
                    CData/*0:0*/ __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlySet__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0;
                    __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlySet__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0 = 0;
                    __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlySet__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0 = 0U;
                    if (vlSelfRef.tb_smoke__DOT__rst_n) {
                        __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlyVal__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0 
                            = vlSelfRef.tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync2;
                        __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlyDim0__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0 
                            = vlSelfRef.tb_smoke__DOT__duv__DOT__u_fifo__DOT__wr_ptr;
                        __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlySet__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0 = 1U;
                        vlSelfRef.tb_smoke__DOT__duv__DOT__fifo_out 
                            = vlSelfRef.tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem
                            [vlSelfRef.tb_smoke__DOT__duv__DOT__u_fifo__DOT__rd_ptr];
                        vlSelfRef.tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync2 
                            = vlSelfRef.tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync1;
                        vlSelfRef.tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync1 
                            = vlSelfRef.tb_smoke__DOT__duv__DOT__adder_out;
                        vlSelfRef.tb_smoke__DOT__duv__DOT__adder_out 
                            = (0x000000ffU & ((IData)(2U) 
                                              + (IData)(vlSelfRef.tb_smoke__DOT__duv__DOT__alu_out)));
                        vlSelfRef.tb_smoke__DOT__duv__DOT__alu_out = 4U;
                    } else {
                        vlSelfRef.tb_smoke__DOT__duv__DOT__fifo_out = 0U;
                        vlSelfRef.tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync2 = 0U;
                        vlSelfRef.tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync1 = 0U;
                        vlSelfRef.tb_smoke__DOT__duv__DOT__adder_out = 0U;
                        vlSelfRef.tb_smoke__DOT__duv__DOT__alu_out = 0U;
                    }
                    if (__Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlySet__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0) {
                        vlSelfRef.tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem[__Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlyDim0__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0] 
                            = __Vinline_0__eval_nba___Vinline_0__nba_sequent__TOP__0___VdlyVal__tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem__v0;
                    }
                    if ((1U & (~ (IData)(vlSelfRef.tb_smoke__DOT__rst_n)))) {
                        vlSelfRef.tb_smoke__DOT__duv__DOT__u_fifo__DOT__wr_ptr = 0U;
                        vlSelfRef.tb_smoke__DOT__duv__DOT__u_fifo__DOT__rd_ptr = 0U;
                    }
                }
            }
        }
        Vtb_smoke___024root___trigger_clear__act(vlSelfRef.__VnbaTriggered);
    }
    return (__VnbaExecute);
}

void Vtb_smoke___024root___eval(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Locals
    IData/*31:0*/ __VnbaIterCount;
    // Body
    __VnbaIterCount = 0U;
    do {
        if (VL_UNLIKELY(((0x00002710U < __VnbaIterCount)))) {
#ifdef VL_DEBUG
            Vtb_smoke___024root___dump_triggers__act(vlSelfRef.__VnbaTriggered, "nba"s);
#endif
            VL_FATAL_MT("sim\\tb_smoke.sv", 1, "", "DIDNOTCONVERGE: NBA region did not converge after '--converge-limit' of 10000 tries");
        }
        __VnbaIterCount = ((IData)(1U) + __VnbaIterCount);
        vlSelfRef.__VinactIterCount = 0U;
        do {
            if (VL_UNLIKELY(((0x00002710U < vlSelfRef.__VinactIterCount)))) {
                VL_FATAL_MT("sim\\tb_smoke.sv", 1, "", "DIDNOTCONVERGE: Inactive region did not converge after '--converge-limit' of 10000 tries");
            }
            vlSelfRef.__VinactIterCount = ((IData)(1U) 
                                           + vlSelfRef.__VinactIterCount);
            vlSelfRef.__VactIterCount = 0U;
            do {
                if (VL_UNLIKELY(((0x00002710U < vlSelfRef.__VactIterCount)))) {
#ifdef VL_DEBUG
                    Vtb_smoke___024root___dump_triggers__act(vlSelfRef.__VactTriggered, "act"s);
#endif
                    VL_FATAL_MT("sim\\tb_smoke.sv", 1, "", "DIDNOTCONVERGE: Active region did not converge after '--converge-limit' of 10000 tries");
                }
                vlSelfRef.__VactIterCount = ((IData)(1U) 
                                             + vlSelfRef.__VactIterCount);
                vlSelfRef.__VactPhaseResult = Vtb_smoke___024root___eval_phase__act(vlSelf);
            } while (vlSelfRef.__VactPhaseResult);
            vlSelfRef.__VinactPhaseResult = Vtb_smoke___024root___eval_phase__inact(vlSelf);
        } while (vlSelfRef.__VinactPhaseResult);
        vlSelfRef.__VnbaPhaseResult = Vtb_smoke___024root___eval_phase__nba(vlSelf);
    } while (vlSelfRef.__VnbaPhaseResult);
}

void Vtb_smoke___024root____VbeforeTrig_he28a119d__0(Vtb_smoke___024root* vlSelf, const char* __VeventDescription) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root____VbeforeTrig_he28a119d__0\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Locals
    VlUnpacked<QData/*63:0*/, 1> __VTmp;
    // Body
    __VTmp[0U] = (QData)((IData)(((((~ (IData)(vlSelfRef.tb_smoke__DOT__clk)) 
                                    & (IData)(vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0)) 
                                   << 2U) | ((IData)(vlSelfRef.tb_smoke__DOT__clk) 
                                             & (~ (IData)(vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0))))));
    vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0 
        = vlSelfRef.tb_smoke__DOT__clk;
    if ((1ULL & __VTmp[0U])) {
        vlSelfRef.__VtrigSched_he28a11dc__0.ready(__VeventDescription);
    }
    if ((4ULL & __VTmp[0U])) {
        vlSelfRef.__VtrigSched_he28a119d__0.ready(__VeventDescription);
    }
    vlSelfRef.__VactTriggeredAcc[0U] = (vlSelfRef.__VactTriggeredAcc[0U] 
                                        | __VTmp[0U]);
}

void Vtb_smoke___024root____VbeforeTrig_he28a11dc__0(Vtb_smoke___024root* vlSelf, const char* __VeventDescription) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root____VbeforeTrig_he28a11dc__0\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Locals
    VlUnpacked<QData/*63:0*/, 1> __VTmp;
    // Body
    __VTmp[0U] = (QData)((IData)(((((~ (IData)(vlSelfRef.tb_smoke__DOT__clk)) 
                                    & (IData)(vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0)) 
                                   << 2U) | ((IData)(vlSelfRef.tb_smoke__DOT__clk) 
                                             & (~ (IData)(vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0))))));
    vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0 
        = vlSelfRef.tb_smoke__DOT__clk;
    if ((1ULL & __VTmp[0U])) {
        vlSelfRef.__VtrigSched_he28a11dc__0.ready(__VeventDescription);
    }
    if ((4ULL & __VTmp[0U])) {
        vlSelfRef.__VtrigSched_he28a119d__0.ready(__VeventDescription);
    }
    vlSelfRef.__VactTriggeredAcc[0U] = (vlSelfRef.__VactTriggeredAcc[0U] 
                                        | __VTmp[0U]);
}

#ifdef VL_DEBUG
void Vtb_smoke___024root___eval_debug_assertions(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_debug_assertions\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
}
#endif  // VL_DEBUG
