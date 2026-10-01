// Verilated -*- C++ -*-
// DESCRIPTION: Verilator output: Model implementation (design independent parts)

#include "Vtb_smoke__pch.h"

//============================================================
// Constructors

Vtb_smoke::Vtb_smoke(VerilatedContext* _vcontextp__, const char* _vcname__)
    : VerilatedModel{*_vcontextp__}
    , vlSymsp{new Vtb_smoke__Syms(contextp(), _vcname__, this)}
    , rootp{&(vlSymsp->TOP)}
{
    // Register model with the context
    contextp()->addModel(this);
}

Vtb_smoke::Vtb_smoke(const char* _vcname__)
    : Vtb_smoke(Verilated::threadContextp(), _vcname__)
{
}

//============================================================
// Destructor

Vtb_smoke::~Vtb_smoke() {
    delete vlSymsp;
}

//============================================================
// Evaluation function

#ifdef VL_DEBUG
void Vtb_smoke___024root___eval_debug_assertions(Vtb_smoke___024root* vlSelf);
#endif  // VL_DEBUG
void Vtb_smoke___024root___eval_static(Vtb_smoke___024root* vlSelf);
void Vtb_smoke___024root___eval_initial(Vtb_smoke___024root* vlSelf);
void Vtb_smoke___024root___eval_settle(Vtb_smoke___024root* vlSelf);
void Vtb_smoke___024root___eval(Vtb_smoke___024root* vlSelf);

void Vtb_smoke::eval_step() {
    VL_DEBUG_IF(VL_DBG_MSGF("+++++TOP Evaluate Vtb_smoke::eval_step\n"); );
#ifdef VL_DEBUG
    // Debug assertions
    Vtb_smoke___024root___eval_debug_assertions(&(vlSymsp->TOP));
#endif  // VL_DEBUG
    vlSymsp->__Vm_deleter.deleteAll();
    if (VL_UNLIKELY(!vlSymsp->__Vm_didInit)) {
        VL_DEBUG_IF(VL_DBG_MSGF("+ Initial\n"););
        Vtb_smoke___024root___eval_static(&(vlSymsp->TOP));
        Vtb_smoke___024root___eval_initial(&(vlSymsp->TOP));
        Vtb_smoke___024root___eval_settle(&(vlSymsp->TOP));
        vlSymsp->__Vm_didInit = true;
    }
    VL_DEBUG_IF(VL_DBG_MSGF("+ Eval\n"););
    Vtb_smoke___024root___eval(&(vlSymsp->TOP));
    // Evaluate cleanup
    Verilated::endOfEval(vlSymsp->__Vm_evalMsgQp);
}

//============================================================
// Events and timing
bool Vtb_smoke::eventsPending() { return !vlSymsp->TOP.__VdlySched.empty() && !contextp()->gotFinish(); }

uint64_t Vtb_smoke::nextTimeSlot() { return vlSymsp->TOP.__VdlySched.nextTimeSlot(); }

//============================================================
// Utilities

const char* Vtb_smoke::name() const {
    return vlSymsp->name();
}

//============================================================
// Invoke final blocks

void Vtb_smoke___024root___eval_final(Vtb_smoke___024root* vlSelf);

VL_ATTR_COLD void Vtb_smoke::final() {
    contextp()->executingFinal(true);
    Vtb_smoke___024root___eval_final(&(vlSymsp->TOP));
    contextp()->executingFinal(false);
}

//============================================================
// Implementations of abstract methods from VerilatedModel

const char* Vtb_smoke::hierName() const { return vlSymsp->name(); }
const char* Vtb_smoke::modelName() const { return "Vtb_smoke"; }
unsigned Vtb_smoke::threads() const { return 1; }
void Vtb_smoke::prepareClone() const { contextp()->prepareClone(); }
void Vtb_smoke::atClone() const {
    contextp()->threadPoolpOnClone();
}
