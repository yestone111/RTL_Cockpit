// 跨时钟域同步器（双触发器）
module cdc_sync (
    input  wire       src_clk,
    input  wire       dst_clk,
    input  wire       rst_n,
    input  wire [7:0] din,
    output wire [7:0] dout
);
    reg [7:0] sync1, sync2;

    always @(posedge dst_clk or negedge rst_n) begin
        if (!rst_n) begin
            sync1 <= 8'd0;
            sync2 <= 8'd0;
        end else begin
            sync1 <= din;
            sync2 <= sync1;
        end
    end

    assign dout = sync2;
    // TODO: 位宽同步需要握手，当前仅演示
endmodule
