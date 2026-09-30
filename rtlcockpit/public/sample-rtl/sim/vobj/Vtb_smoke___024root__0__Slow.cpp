// Verilated -*- C++ -*-
// DESCRIPTION: Verilator output: Design implementation internals
// See Vtb_smoke.h for the primary calling header

#include "Vtb_smoke__pch.h"

void Vtb_smoke___024root___timing_ready(Vtb_smoke___024root* vlSelf);

VL_ATTR_COLD void Vtb_smoke___024root___eval_static(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_static\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Body
    {
        // Inlined CFunc: _eval_static__TOP
        vlSelfRef.tb_smoke__DOT__clk = 0U;
        vlSelfRef.tb_smoke__DOT__rst_n = 0U;
    }
    vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0 = 0U;
    vlSelfRef.__Vtrigprevexpr___TOP__tb_smoke__DOT__rst_n__0 = 0U;
    Vtb_smoke___024root___timing_ready(vlSelf);
    do {
        vlSelfRef.__VactTriggeredAcc[vlSelfRef.__Vi] 
            = vlSelfRef.__VactTriggered[vlSelfRef.__Vi];
        vlSelfRef.__Vi = ((IData)(1U) + vlSelfRef.__Vi);
    } while ((0U >= vlSelfRef.__Vi));
}

VL_ATTR_COLD void Vtb_smoke___024root___eval_final(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_final\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
}

VL_ATTR_COLD void Vtb_smoke___024root___eval_settle(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___eval_settle\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
}

bool Vtb_smoke___024root___trigger_anySet__act(const VlUnpacked<QData/*63:0*/, 1> &in);

#ifdef VL_DEBUG
VL_ATTR_COLD void Vtb_smoke___024root___dump_triggers__act(const VlUnpacked<QData/*63:0*/, 1> &triggers, const std::string &tag) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___dump_triggers__act\n"); );
    // Body
    if ((1U & (~ (IData)(Vtb_smoke___024root___trigger_anySet__act(triggers))))) {
        VL_DBG_MSGS("         No '" + tag + "' region triggers active\n");
    }
    if ((1U & (IData)(triggers[0U]))) {
        VL_DBG_MSGS("         '" + tag + "' region trigger index 0 is active: @(posedge tb_smoke.clk)\n");
    }
    if ((1U & (IData)((triggers[0U] >> 1U)))) {
        VL_DBG_MSGS("         '" + tag + "' region trigger index 1 is active: @(negedge tb_smoke.rst_n)\n");
    }
    if ((1U & (IData)((triggers[0U] >> 2U)))) {
        VL_DBG_MSGS("         '" + tag + "' region trigger index 2 is active: @(negedge tb_smoke.clk)\n");
    }
    if ((1U & (IData)((triggers[0U] >> 3U)))) {
        VL_DBG_MSGS("         '" + tag + "' region trigger index 3 is active: @([true] __VdlySched.awaitingCurrentTime())\n");
    }
}
#endif  // VL_DEBUG

VL_ATTR_COLD void Vtb_smoke___024root___ctor_var_reset(Vtb_smoke___024root* vlSelf) {
    VL_DEBUG_IF(VL_DBG_MSGF("+    Vtb_smoke___024root___ctor_var_reset\n"); );
    Vtb_smoke__Syms* const __restrict vlSymsp VL_ATTR_UNUSED = vlSelf->vlSymsp;
    auto& vlSelfRef = std::ref(*vlSelf).get();
    // Body
    const uint64_t __VscopeHash = VL_MURMUR64_HASH(vlSelf->vlNamep);
    vlSelf->tb_smoke__DOT__duv__DOT__alu_out = VL_SCOPED_RAND_RESET_I(8, __VscopeHash, 17508627999737478799ull);
    vlSelf->tb_smoke__DOT__duv__DOT__adder_out = VL_SCOPED_RAND_RESET_I(8, __VscopeHash, 17380235082196793372ull);
    vlSelf->tb_smoke__DOT__duv__DOT__fifo_out = VL_SCOPED_RAND_RESET_I(8, __VscopeHash, 6560639709125857183ull);
    for (int __Vi0 = 0; __Vi0 < 4; ++__Vi0) {
        vlSelf->tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem[__Vi0] = VL_SCOPED_RAND_RESET_I(8, __VscopeHash, 16621477775337382237ull);
    }
    vlSelf->tb_smoke__DOT__duv__DOT__u_fifo__DOT__wr_ptr = VL_SCOPED_RAND_RESET_I(2, __VscopeHash, 15793503480906009729ull);
    vlSelf->tb_smoke__DOT__duv__DOT__u_fifo__DOT__rd_ptr = VL_SCOPED_RAND_RESET_I(2, __VscopeHash, 9587565222489796261ull);
    vlSelf->tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync1 = VL_SCOPED_RAND_RESET_I(8, __VscopeHash, 778103154666308126ull);
    vlSelf->tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync2 = VL_SCOPED_RAND_RESET_I(8, __VscopeHash, 4594894768686571054ull);
    for (int __Vi0 = 0; __Vi0 < 1; ++__Vi0) {
        vlSelf->__VactTriggered[__Vi0] = 0;
    }
    for (int __Vi0 = 0; __Vi0 < 1; ++__Vi0) {
        vlSelf->__VactTriggeredAcc[__Vi0] = 0;
    }
    vlSelf->__Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0 = 0;
    vlSelf->__Vtrigprevexpr___TOP__tb_smoke__DOT__rst_n__0 = 0;
    for (int __Vi0 = 0; __Vi0 < 1; ++__Vi0) {
        vlSelf->__VnbaTriggered[__Vi0] = 0;
    }
    vlSelf->__Vi = 0;
}
