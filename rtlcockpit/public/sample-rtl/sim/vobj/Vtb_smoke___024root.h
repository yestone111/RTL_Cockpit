// Verilated -*- C++ -*-
// DESCRIPTION: Verilator output: Design internal header
// See Vtb_smoke.h for the primary calling header

#ifndef VERILATED_VTB_SMOKE___024ROOT_H_
#define VERILATED_VTB_SMOKE___024ROOT_H_  // guard

#include "verilated.h"
#include "verilated_timing.h"


class Vtb_smoke__Syms;

class alignas(VL_CACHE_LINE_BYTES) Vtb_smoke___024root final {
  public:

    // DESIGN SPECIFIC STATE
    CData/*0:0*/ tb_smoke__DOT__clk;
    CData/*0:0*/ tb_smoke__DOT__rst_n;
    CData/*7:0*/ tb_smoke__DOT__duv__DOT__alu_out;
    CData/*7:0*/ tb_smoke__DOT__duv__DOT__adder_out;
    CData/*7:0*/ tb_smoke__DOT__duv__DOT__fifo_out;
    CData/*1:0*/ tb_smoke__DOT__duv__DOT__u_fifo__DOT__wr_ptr;
    CData/*1:0*/ tb_smoke__DOT__duv__DOT__u_fifo__DOT__rd_ptr;
    CData/*7:0*/ tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync1;
    CData/*7:0*/ tb_smoke__DOT__duv__DOT__u_cdc__DOT__sync2;
    CData/*0:0*/ __Vtrigprevexpr___TOP__tb_smoke__DOT__clk__0;
    CData/*0:0*/ __Vtrigprevexpr___TOP__tb_smoke__DOT__rst_n__0;
    CData/*0:0*/ __VactPhaseResult;
    CData/*0:0*/ __VinactPhaseResult;
    CData/*0:0*/ __VnbaPhaseResult;
    IData/*31:0*/ __VactIterCount;
    IData/*31:0*/ __VinactIterCount;
    IData/*31:0*/ __Vi;
    VlUnpacked<CData/*7:0*/, 4> tb_smoke__DOT__duv__DOT__u_fifo__DOT__mem;
    VlUnpacked<QData/*63:0*/, 1> __VactTriggered;
    VlUnpacked<QData/*63:0*/, 1> __VactTriggeredAcc;
    VlUnpacked<QData/*63:0*/, 1> __VnbaTriggered;
    VlDelayScheduler __VdlySched;
    VlTriggerScheduler __VtrigSched_he28a119d__0;
    VlTriggerScheduler __VtrigSched_he28a11dc__0;

    // INTERNAL VARIABLES
    Vtb_smoke__Syms* vlSymsp;
    const char* vlNamep;

    // CONSTRUCTORS
    Vtb_smoke___024root(Vtb_smoke__Syms* symsp, const char* namep);
    ~Vtb_smoke___024root();
    VL_UNCOPYABLE(Vtb_smoke___024root);

    // INTERNAL METHODS
    void __Vconfigure(bool first);
};


#endif  // guard
